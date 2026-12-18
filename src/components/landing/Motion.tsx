'use client';

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '@/components/ui';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** True once the element has scrolled into view (never flips back). */
export function useInView<T extends Element>(ref: RefObject<T | null>, threshold = 0.25): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setInView(true);
      },
      { threshold },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, inView, threshold]);
  return inView;
}

/**
 * Marks its subtree `data-inview="true"` once visible. Children animate with the
 * named group variant: `group-data-[inview=true]/iv:opacity-100`.
 */
export function InView({ children, className, threshold }: { children: ReactNode; className?: string; threshold?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, threshold);
  return (
    <div ref={ref} data-inview={inView} className={cn('group/iv', className)}>
      {children}
    </div>
  );
}

/** Counts from 0 to `to` with an ease-out curve once on screen. */
export function CountUp({ to, delay = 0, duration = 1100 }: { to: number; delay?: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, 0.5);
  const [value, setValue] = useState(0);

  useEffect(() => {
    if (!inView) return;
    if (reducedMotion()) return setValue(to);
    let frame = 0;
    const start = performance.now() + delay;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      setValue(Math.round(to * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [inView, to, delay, duration]);

  return <span ref={ref}>{value}</span>;
}

/** A soft light that follows the pointer across its children. */
export function Spotlight({ children, className }: { children: ReactNode; className?: string }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  function onMove(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPos({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  }

  const light: CSSProperties | undefined = pos
    ? { background: `radial-gradient(420px circle at ${pos.x}px ${pos.y}px, rgba(37,99,235,0.10), transparent 70%)` }
    : undefined;

  return (
    <div onPointerMove={onMove} onPointerLeave={() => setPos(null)} className={cn('relative', className)}>
      <div aria-hidden="true" style={light} className={cn('pointer-events-none absolute inset-0 transition-opacity duration-500', pos ? 'opacity-100' : 'opacity-0')} />
      {children}
    </div>
  );
}
