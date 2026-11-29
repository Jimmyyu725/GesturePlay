// i18n.js — UI string table shared by the popup and the content script.
// Code, comments and keys are English; only the localized VALUES carry other
// languages (this is localization data, the user-facing translation feature).
// Exposes globalThis.GSI18N = { dict, resolve(stored), t(lang, key) }.
(function (root) {
  "use strict";

  const dict = {
    en: {
      labEnabled: "Enable GesturePlay",
      statusOn: "On · camera runs on video pages only",
      statusOff: "Off · camera and gestures stopped",
      secScrub: "Scrub",
      descScrub: "Pinch with fingers up, then move left or right",
      secPlay: "Play / pause",
      descPlay: "Hold a fist for a moment",
      labRange: "Scrub range",
      hintRange: "one full hand sweep",
      range30s: "30 s",
      range1m: "1 min",
      range2m: "2 min",
      range5m: "5 min",
      rangeWhole: "All",
      labDeadzone: "Start deadzone",
      deadLo: "Sensitive",
      deadHi: "Steady",
      labPinch: "Pinch sensitivity",
      pinchLo: "Tight",
      pinchHi: "Loose",
      labFingers: "Fingers required to scrub",
      hintFingers: "More = fewer accidental scrubs",
      labHold: "Fist hold time",
      holdLo: "Quick",
      holdHi: "Slow",
      labLanguage: "Language",
      langAuto: "Auto (follow browser)",
      labPreview: "Camera preview",
      hintPreview: "Shows the tracked hand, for tuning",
      reset: "Reset to defaults",
      // in-page toasts
      hint: "GesturePlay: about to request camera access — click Allow (asked once; video is processed locally and never uploaded)",
      cameraDenied: "GesturePlay: camera blocked. Click the camera icon on the left of the address bar, set it to Allow, then reload the page.",
      cameraMissing: "GesturePlay: no camera found. Connect a webcam, then reload the page.",
      cameraBusy: "GesturePlay: the camera is in use by another app. Close that app, then reload the page.",
      cameraFail: "GesturePlay: failed to start the camera. Reload the page to try again.",
      cameraLost: "GesturePlay: camera disconnected. Reconnect it, then reload the page.",
      reloadNeeded: "GesturePlay stopped on this page because the extension was updated or turned off. Reload the page to use gestures again.",
      modelFail: "GesturePlay: failed to load the hand model. Reload the page to try again.",
      detectFail: "GesturePlay: hand detection error. Reload the page to try again.",
      initFail: "GesturePlay: initialization failed — ",
    },
    zh: {
      labEnabled: "启用 GesturePlay",
      statusOn: "已开启 · 只在视频页使用摄像头",
      statusOff: "已关闭 · 摄像头和手势均已停用",
      secScrub: "拖动进度",
      descScrub: "捏合并竖起其余手指,然后左右移动",
      secPlay: "播放 / 暂停",
      descPlay: "握拳保持片刻",
      labRange: "拖动范围",
      hintRange: "手横扫一整幅画面",
      range30s: "30 秒",
      range1m: "1 分钟",
      range2m: "2 分钟",
      range5m: "5 分钟",
      rangeWhole: "全片",
      labDeadzone: "起步死区",
      deadLo: "灵敏",
      deadHi: "稳定",
      labPinch: "捏合灵敏度",
      pinchLo: "捏紧",
      pinchHi: "宽松",
      labFingers: "拖动需竖起的手指数",
      hintFingers: "越多越不容易误触",
      labHold: "握拳保持时长",
      holdLo: "快",
      holdHi: "慢",
      labLanguage: "语言",
      langAuto: "跟随系统",
      labPreview: "摄像头预览",
      hintPreview: "显示识别到的手,调试时用",
      reset: "恢复默认",
      // in-page toasts
      hint: "GesturePlay:即将请求摄像头权限,请点击「允许」(只问一次,画面仅本地处理、不上传)",
      cameraDenied: "GesturePlay:摄像头未授权。请点地址栏左侧的摄像头图标改为「允许」,然后刷新页面。",
      cameraMissing: "GesturePlay:没有找到摄像头。请接上摄像头后刷新页面。",
      cameraBusy: "GesturePlay:摄像头正被其他程序占用。请关闭该程序后刷新页面。",
      cameraFail: "GesturePlay:无法启动摄像头,请刷新页面重试。",
      cameraLost: "GesturePlay:摄像头连接已断开,请重新连接后刷新页面。",
      reloadNeeded: "GesturePlay:扩展已更新或被停用,本页的手势已停止。刷新页面后可继续使用。",
      modelFail: "GesturePlay:手势模型加载失败,请刷新页面重试。",
      detectFail: "GesturePlay:手势识别异常,请刷新页面重试。",
      initFail: "GesturePlay:初始化失败 — ",
    },
  };

  // Resolve a stored choice ("auto"|"zh"|"en") to a concrete language.
  function resolve(stored) {
    if (stored === "zh" || stored === "en") return stored;
    const n = (navigator.language || "en").toLowerCase();
    return n.indexOf("zh") === 0 ? "zh" : "en";
  }

  function t(lang, key) {
    const l = dict[lang] ? lang : "en";
    return (dict[l] && dict[l][key]) || dict.en[key] || key;
  }

  root.GSI18N = { dict: dict, resolve: resolve, t: t };
})(typeof globalThis !== "undefined" ? globalThis : this);
