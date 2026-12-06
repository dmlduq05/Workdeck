// 픽셀 Claude 마스코트 (public/hero/clawd.png 4칸 스프라이트). 평소엔 깜빡이고, .busy 면 걷는다. 모양은 css/home-hero.css
import { el } from './core.js';

export function clawd(cls = '') {
  const c = el('span', 'clawd ' + cls);
  c.setAttribute('aria-hidden', 'true');
  return c;
}
