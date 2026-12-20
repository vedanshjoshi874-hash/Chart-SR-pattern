const DEFAULTS = {
  showSR: true, showPatterns: true, showChartPatterns: true, nearSROnly: false,
  minTouches: 3, maxLines: 4, pivotBars: 3, maxChartPatterns: 4,
  supportColor: '#2962ff', resistanceColor: '#ff9800',
  upColor: '#089981', downColor: '#f23645'
};
chrome.storage.sync.get(DEFAULTS, (v) => {
  for (const k of Object.keys(DEFAULTS)) {
    const el = document.getElementById(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!v[k]; else el.value = v[k];
  }
});
function save(e) {
  const el = e.target;
  if (!el || !(el.id in DEFAULTS)) return;
  const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  chrome.storage.sync.set({ [el.id]: val });
}
document.addEventListener('change', save);
document.addEventListener('input', save);
