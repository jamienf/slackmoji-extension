const APP = "app.html";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "slackmoji", title: "Make Slack emoji from this image", contexts: ["image"] });
});

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: APP }));

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== "slackmoji" || !info.srcUrl) return;
  chrome.tabs.create({ url: `${APP}?src=${encodeURIComponent(info.srcUrl)}` });
});
