// Background: starts the snip, captures + crops the tab, opens the result window.
// Runs as a service worker in Chrome and as an event page in Firefox.
const api = globalThis.browser ?? globalThis.chrome;

const PANEL_URL = 'panel/panel.html';
let pending = null; // latest snip, handed to the panel on request

let pendingShot = null; // full screenshot waiting for a region, for pages that can't be scripted

api.action.onClicked.addListener(async (tab) => {
  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/snip.js'] });
  } catch (e) {
    // The PDF viewer and browser-internal pages can't be scripted, but they can
    // still be photographed: select the region on a screenshot instead.
    await snipOnScreenshot(tab);
  }
});

async function snipOnScreenshot(tab) {
  try {
    const dataUrl = await api.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    pendingShot = dataUrl;
    await api.tabs.create({
      url: api.runtime.getURL(`snip/snip.html?tab=${tab.id}`),
      windowId: tab.windowId,
      index: tab.index + 1,
    });
  } catch (e) {
    pending = { error: 'The browser does not allow capturing this page. Paste text or a screenshot here instead (Ctrl+V).' };
    await openPanel();
  }
}

// The selector page names the tab it was opened from in its address, so this
// works even if the browser suspended and restarted the background meanwhile.
async function closeSnipTab(sender) {
  pendingShot = null;
  const back = Number(new URL(sender.url || sender.tab?.url || 'x:/').searchParams.get('tab'));
  if (back) await api.tabs.update(back, { active: true }).catch(() => {});
  if (sender.tab) await api.tabs.remove(sender.tab.id).catch(() => {});
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'snip-done') {
    handleSnip(msg, sender).catch((e) => {
      pending = { error: 'Could not capture the page: ' + (e?.message || e) };
      return openPanel();
    });
    return false;
  }
  if (msg?.type === 'get-shot') {
    sendResponse(pendingShot);
    return false;
  }
  if (msg?.type === 'shot-cancel') {
    closeSnipTab(sender);
    return false;
  }
  if (msg?.type === 'shot-done') {
    pending = { text: '', pageLang: '', image: msg.image, scale: msg.scale || 1 };
    closeSnipTab(sender)
      .then(openPanel)
      .catch(() => {});
    return false;
  }
  if (msg?.type === 'get-snip') {
    sendResponse(pending);
    return false;
  }
  return false;
});

async function handleSnip(msg, sender) {
  const snip = { text: msg.text || '', pageLang: msg.pageLang || '', image: null, scale: 1 };
  try {
    const dataUrl = await api.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' });
    const cropped = await crop(dataUrl, msg.rect, msg.vw);
    snip.image = cropped.dataUrl;
    snip.scale = cropped.scale;
  } catch (e) {
    if (!snip.text) throw e; // no screenshot and no page text: nothing to work with
  }
  pending = snip;
  await openPanel();
}

async function crop(dataUrl, rect, viewportWidth) {
  const blob = await (await fetch(dataUrl)).blob();
  const full = await createImageBitmap(blob);
  const scale = full.width / viewportWidth; // device pixels per CSS pixel (zoom + HiDPI)
  const sx = Math.max(0, Math.round(rect.x * scale));
  const sy = Math.max(0, Math.round(rect.y * scale));
  const sw = Math.max(1, Math.min(full.width - sx, Math.round(rect.w * scale)));
  const sh = Math.max(1, Math.min(full.height - sy, Math.round(rect.h * scale)));
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext('2d').drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
  full.close();
  const out = await canvas.convertToBlob({ type: 'image/png' });
  return { dataUrl: 'data:image/png;base64,' + toBase64(await out.arrayBuffer()), scale };
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function openPanel() {
  const { panelWindowId } = await api.storage.session.get('panelWindowId');
  if (panelWindowId != null) {
    try {
      await api.windows.update(panelWindowId, { focused: true });
      api.runtime.sendMessage({ type: 'new-snip' }).catch(() => {});
      return;
    } catch (e) {
      // window was closed; fall through and make a new one
    }
  }
  const win = await api.windows.create({
    url: api.runtime.getURL(PANEL_URL),
    type: 'popup',
    width: 480,
    height: 700,
  });
  await api.storage.session.set({ panelWindowId: win.id });
}
