// The "I'm not a robot" box on the sign-in form (Google reCAPTCHA).
const SCRIPT = 'https://www.google.com/recaptcha/api.js?render=explicit&onload=onRobotCheckReady&hl=zh-CN';
// Google's normal box is 304px wide, which does not fit the sign-in card on a narrow phone.
const NARROW_SCREEN = '(max-width: 399px)';

const state = { siteKey: '', widget: null };

export const isRobotCheckOn = () => Boolean(state.siteKey);

// Loads Google's script once and draws the box into `container`.
export function showRobotCheck(siteKey, container, onProblem) {
  if (!siteKey || state.siteKey) return;
  state.siteKey = siteKey;
  window.onRobotCheckReady = () => {
    const size = window.matchMedia(NARROW_SCREEN).matches ? 'compact' : 'normal';
    state.widget = window.grecaptcha.render(container, { sitekey: siteKey, size });
  };
  const script = document.createElement('script');
  script.src = SCRIPT;
  script.defer = true;
  script.addEventListener('error', () => onProblem('人机验证没有加载成功，请刷新页面再试。'));
  document.head.append(script);
}

// The one-time pass for this sign-in, or '' while the box is not ticked.
export function robotToken() {
  return state.widget === null ? '' : window.grecaptcha.getResponse(state.widget) || '';
}

// A pass works once, so every attempt needs a fresh one.
export function resetRobotCheck() {
  if (state.widget !== null) window.grecaptcha.reset(state.widget);
}
