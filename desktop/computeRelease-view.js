// GPU の解放の確認の表示。文字列は textContent で入れる（ジョブの名前はプラグイン由来。HTML として解釈しない）。
const $ = (id) => document.getElementById(id);
window.graphyRelease.onShow((view) => {
  document.title = view.title;
  $("lead").textContent = view.lead;
  $("consequence").textContent = view.consequence;
  const cells = (tag, values) => {
    const tr = document.createElement("tr");
    for (const v of values) {
      const c = document.createElement(tag);
      c.textContent = v;
      tr.appendChild(c);
    }
    return tr;
  };
  if (view.rows.length > 0) {
    $("job-head").appendChild(cells("th", view.columns));
    for (const r of view.rows) $("job-body").appendChild(cells("td", r));
  } else {
    $("jobs").hidden = true;
  }
  $("keep").textContent = view.keep;
  $("release").textContent = view.release;
  $("keep").addEventListener("click", () => window.graphyRelease.decide(false));
  $("release").addEventListener("click", () => window.graphyRelease.decide(true));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.graphyRelease.decide(false);
  });
  $("keep").focus();
});
