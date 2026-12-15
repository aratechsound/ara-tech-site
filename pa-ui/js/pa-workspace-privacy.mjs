// The workspace keeps these functions as the shared interface for existing callers.
// Values are displayed only where the caller deliberately renders them.
export function privateMoney(value, currency = 'JPY') {
  if (value == null) return '未設定';
  return new Intl.NumberFormat('ja-JP', {
    style: 'currency', currency, maximumFractionDigits: currency === 'JPY' ? 0 : 2
  }).format(Number(value));
}

export function privateText(text = '') { return String(text ?? ''); }
export function setPrivateAmount(input, value) { input.value = String(value ?? ''); }
export function readPrivateAmount(input) { return input.value; }
export function releasePrivateAmount() {}
export function privateFrame(frame, kind, value) { frame[kind] = value; frame.hidden = false; }
export function releasePrivateFrame() {}
export function resetPrivacy() {}
