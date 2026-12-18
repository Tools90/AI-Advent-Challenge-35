import { useEffect, useRef, useState, type CSSProperties } from "react";

const COLORS = ["#22d3ee", "#f472b6", "#facc15", "#34d399", "#fb923c", "#a78bfa", "#60a5fa", "#f87171"];

type Particle = {
  id: string;
  dx: number;
  dy: number;
  size: number;
  delay: number;
  duration: number;
  color: string;
};

type Burst = {
  id: number;
  x: number;
  y: number;
  radius: number;
  particles: Particle[];
};

export function FireworksButton() {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const timerRef = useRef<number | null>(null);
  const [burst, setBurst] = useState<Burst | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  function trigger() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const radius = Math.max(rect.width, rect.height) * 1.5;
    const wave = (count: number, minDistance: number, maxDistance: number, delay: number, minSize: number, maxSize: number) =>
      Array.from({ length: count }, (): Particle => {
        const angle = Math.random() * Math.PI * 2;
        const distance = radius * (minDistance + Math.random() * (maxDistance - minDistance));
        return {
          id: `${delay}-${Math.random().toString(36).slice(2)}`,
          dx: Math.cos(angle) * distance,
          dy: Math.sin(angle) * distance,
          size: minSize + Math.random() * (maxSize - minSize),
          delay: delay + Math.random() * 70,
          duration: 850 + Math.random() * 500,
          color: COLORS[Math.floor(Math.random() * COLORS.length)] ?? "#22d3ee",
        };
      });

    const particles = [
      ...wave(48, 0.25, 0.75, 0, 4, 8),
      ...wave(30, 0.35, 1, 140, 3, 6),
      ...wave(18, 0.55, 1.05, 280, 2, 5),
    ];

    setBurst({
      id: Date.now(),
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      radius,
      particles,
    });
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setBurst(null), 2300);
  }

  return (
    <>
      <button ref={buttonRef} type="button" className="fireworks-button" onClick={trigger}>
        Сделать что-то крутое
      </button>
      {burst ? (
        <div
          key={burst.id}
          className="fireworks-layer"
          style={{ left: burst.x, top: burst.y }}
          aria-hidden="true"
        >
          <span
            className="fireworks-ring"
            style={{ "--ring-size": `${burst.radius * 2}px` } as CSSProperties}
          />
          {burst.particles.map((particle) => (
            <span
              key={particle.id}
              className="firework-particle"
              style={
                {
                  "--dx": `${particle.dx}px`,
                  "--dy": `${particle.dy}px`,
                  "--size": `${particle.size}px`,
                  "--delay": `${particle.delay}ms`,
                  "--duration": `${particle.duration}ms`,
                  "--color": particle.color,
                } as CSSProperties
              }
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
