/**
 * A small yellow dot that flies from the "Add" button to the cart, so people see
 * where their item went. Pure decoration: it never touches the cart itself, and it
 * does nothing for people who asked their system for less motion.
 */
export function flyToCart(from: Element) {
  if (typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  // On phones the cart lives in the bottom bar; otherwise it's the header button
  const targets = ['.mobile-cart-bar button', '.cart-button'];
  const target = targets
    .map((s) => document.querySelector(s))
    .find((el): el is Element => !!el && el.getBoundingClientRect().width > 0);
  if (!target) return;

  const a = from.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  const dot = document.createElement('span');
  dot.className = 'fly-dot';
  dot.setAttribute('aria-hidden', 'true');
  dot.style.left = `${a.left + a.width / 2 - 12}px`;
  dot.style.top = `${a.top + a.height / 2 - 12}px`;
  document.body.appendChild(dot);

  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const anim = dot.animate(
    [
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 60}px) scale(0.8)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.3)`, opacity: 0.4 },
    ],
    { duration: 650, easing: 'cubic-bezier(.5,0,.4,1)' },
  );
  anim.onfinish = () => dot.remove();
  anim.oncancel = () => dot.remove();
}
