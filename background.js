// Click the toolbar icon to switch the S/R + pattern overlay on or off for the current tab.
const FILES = ['core.js', 'content.js'];

function setBadge(tabId, on) {
  chrome.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#2962ff' });
}

async function toggle(tab) {
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'toggle' });
    setBadge(tab.id, r && r.active);
  } catch (e) {
    // content script not there yet (tab opened before install / reload): inject it, then switch on
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: FILES });
      await new Promise((res) => setTimeout(res, 150));
      const r = await chrome.tabs.sendMessage(tab.id, { type: 'toggle' });
      setBadge(tab.id, r && r.active);
    } catch (err) {
      chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
      chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#787b86' });
      chrome.action.setTitle({ tabId: tab.id, title: 'Open a TradingView chart tab, then click again' });
    }
  }
}

chrome.action.onClicked.addListener(toggle);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') chrome.action.setBadgeText({ tabId, text: '' });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'options') chrome.runtime.openOptionsPage();
});
