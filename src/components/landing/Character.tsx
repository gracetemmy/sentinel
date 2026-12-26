"use client";

import { useEffect, useRef } from "react";
import { Clock3, ShieldCheck } from "lucide-react";

// Deterministic flake layout (no Math.random during render).
const FLAKES = Array.from({ length: 18 }, (_, i) => ({
  left: (i * 37) % 100,
  size: 3 + ((i * 7) % 4),
  duration: 9 + ((i * 13) % 9),
  delay: -((i * 29) % 17),
  opacity: 0.35 + ((i * 11) % 5) / 10,
}));

/**
 * The SENTINEL companion, based on the client-supplied yeti reference.
 * Motion: gentle idle float, soft ambient light, light snowfall and a
 * restrained tilt toward the cursor. All of it is disabled under
 * prefers-reduced-motion.
 */
export function Character() {
  const tiltRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = tiltRef.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;

    let raf = 0;
    let tx = 0, ty = 0, cx = 0, cy = 0;
    const onMove = (e: PointerEvent) => {
      tx = (e.clientX / window.innerWidth - 0.5) * 2;
      ty = (e.clientY / window.innerHeight - 0.5) * 2;
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const tick = () => {
      cx += (tx - cx) * 0.08;
      cy += (ty - cy) * 0.08;
      el.style.transform = `perspective(900px) rotateY(${cx * 5}deg) rotateX(${-cy * 4}deg)`;
      raf = Math.abs(tx - cx) + Math.abs(ty - cy) > 0.002 ? requestAnimationFrame(tick) : 0;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className="relative mx-auto w-full max-w-[460px] animate-fade-up [animation-delay:200ms]">
      {/* ambient light */}
      <div
        className="pointer-events-none absolute -inset-10 -z-10 animate-glow rounded-full bg-[radial-gradient(circle_at_50%_45%,rgb(72_168_216/0.35),rgb(168_216_240/0.25)_45%,transparent_70%)] blur-2xl"
        aria-hidden
      />
      <div className="animate-float">
        <div ref={tiltRef} className="relative transition-transform duration-300 ease-out will-change-transform">
          <div className="relative overflow-hidden rounded-[28px] border border-white shadow-[0_40px_80px_-30px_rgb(31_111_168/0.45)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/yeti.webp"
              alt="SENTINEL's companion: a white, fluffy yeti with a blue face, sitting on an ice throne holding a game controller"
              width={895}
              height={892}
              fetchPriority="high"
              className="block aspect-square w-full object-cover"
            />
            {/* snowfall */}
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
              {FLAKES.map((f, i) => (
                <span
                  key={i}
                  className="absolute -top-4 block h-[110%] animate-snow motion-reduce:hidden"
                  style={{ left: `${f.left}%`, animationDuration: `${f.duration}s`, animationDelay: `${f.delay}s` }}
                >
                  <span
                    className="block rounded-full bg-white"
                    style={{ width: f.size, height: f.size, opacity: f.opacity }}
                  />
                </span>
              ))}
            </div>
            <div className="pointer-events-none absolute inset-0 rounded-[28px] ring-1 ring-inset ring-fg/5" aria-hidden />
                  </div>

          {/* small glass details that tell the product story */}
          <div className="glass absolute -left-6 top-[14%] hidden rounded-xl px-3 py-2 text-xs sm:block" aria-hidden>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-allow" />
              <div>
                <div className="font-medium">Purchase · $240</div>
                <div className="text-muted">Allowed by policy</div>
              </div>
            </div>
          </div>
          <div className="glass absolute -right-5 bottom-[16%] hidden rounded-xl px-3 py-2 text-xs sm:block" aria-hidden>
            <div className="flex items-center gap-2">
              <Clock3 className="h-4 w-4 text-hold" />
              <div>
                <div className="font-medium">Purchase · $1,840</div>
                <div className="text-muted">Held for approval</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
