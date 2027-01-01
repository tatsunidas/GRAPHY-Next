// 確認の窓（aiConsent.html）の表示。文字列は textContent で入れる（HTML として解釈しない）。
const $ = (id) => document.getElementById(id);

function row(key, value, testid) {
  const d = document.createElement("div");
  d.className = "row";
  const k = document.createElement("span");
  k.className = "key";
  k.textContent = key;
  const v = document.createElement("span");
  v.className = "val";
  v.textContent = value;
  if (testid) v.dataset.testid = testid;
  d.append(k, v);
  $("rows").appendChild(d);
}

function showText(id, text) {
  $(id).hidden = false;
  $(id).textContent = text;
}

function showSend(info, s) {
  const display = info.images.some((i) => i.origin === "display");
  $("title").textContent =
    info.sender === "plugin"
      ? s.headPlugin.replace("{plugin}", () => info.pluginName || "?")
      : info.images.every((i) => i.origin === "display") ? s.headDisplay : s.headOther;
  row(s.destination, `${info.destination.label} (${info.destination.host})`, "ai-consent-destination");
  row(s.model, info.model, "ai-consent-model");
  row(s.instruction, info.instruction || "-", "ai-consent-instruction");
  // レポートのキー画像は枚数でまとめる（1 枚ずつ名前を並べない）
  const keys = info.images.every((i) => i.origin === "reportKeyImage");
  const sources = info.images.map((i) => (s.origins[i.origin] || s.origins.unknown) + (i.label && !keys ? `: ${i.label}` : ""));
  row(s.origin, [...new Set(sources)].join(" / ") + (keys ? s.count.replace("{n}", String(info.images.length)) : ""), "ai-consent-origin");
  if (info.destination.plaintext) showText("plaintext", s.plaintext);

  const masked = (i) => i.origin === "display" || i.origin === "reportKeyImage";
  const notApplied = info.images.some((i) => masked(i) && i.mask === "not-applied");
  const none = info.images.some((i) => masked(i) && i.mask === "none");
  if (notApplied || none) {
    $("mask").hidden = false;
    const tag = info.images.some((i) => masked(i) && i.mask !== "masked" && i.burnedIn);
    const unknown = info.images.some((i) => masked(i) && i.mask !== "masked" && i.burnedInUnknown);
    $("mask-text").textContent = (notApplied ? s.notApplied : s.noMask) + (tag ? " " + s.burnedInTag : "") + (unknown ? " " + s.burnedInUnknown : "");
    $("mask-how").textContent = s.noMaskHow;
  }

  const box = $("images");
  box.hidden = false;
  if (info.images.length > 1) box.classList.add("many");
  for (const image of info.images) {
    const el = document.createElement("img");
    el.alt = "";
    el.src = `data:${image.mimeType};base64,${image.base64}`;
    el.addEventListener("click", () => el.classList.toggle("full"));
    box.appendChild(el);
  }
  const painted = display || info.images.some((i) => i.origin === "reportKeyImage" && i.mask === "masked");
  showText("note", painted && !notApplied && !none ? s.notePainted : s.noteLook);
  $("footnote").textContent = s.strip;
  $("ok").textContent = s.send;
}

function showKeyless(info, s) {
  $("title").textContent = s.keylessHead;
  row(s.label, info.label, "ai-consent-label");
  row(s.endpoint, info.endpoint, "ai-consent-destination");
  showText("keyless", s.keylessWarn);
  if (info.plaintext) showText("plaintext", s.plaintext);
  $("spacer").hidden = false;
  $("ok").textContent = s.allow;
}

window.graphyAiConsent.onShow(({ mode, info, strings }) => {
  document.title = mode === "send" ? strings.sendTitle : strings.keylessTitle;
  if (mode === "send") showSend(info, strings);
  else showKeyless(info, strings);
  $("cancel").textContent = strings.cancel;
  $("ok").addEventListener("click", () => window.graphyAiConsent.decide(true));
  $("cancel").addEventListener("click", () => window.graphyAiConsent.decide(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.graphyAiConsent.decide(false);
  });
  $("cancel").focus();
});
