import { useEffect, useRef, useState, type CSSProperties } from "react";

const COLORS = ["#22d3ee", "#f472b6", "#facc15", "#34d399", "#fb923c", "#a78bfa", "#60a5fa", "#f87171"];
const STAR_COLORS = ["#fde68a", "#facc15", "#fef3c7", "#67e8f9", "#fbcfe8"];
const SPARK_COLORS = ["#fb923c", "#facc15", "#fef3c7", "#f97316", "#67e8f9"];
const PETAL_COLORS = ["#f9a8d4", "#f472b6", "#fbcfe8", "#fecdd3", "#fff1f2"];
const BUBBLE_COLORS = ["rgba(103,232,249,0.8)", "rgba(196,181,253,0.8)", "rgba(244,114,182,0.75)", "rgba(134,239,172,0.75)"];
const LIGHTNING_COLORS = ["#67e8f9", "#fde68a", "#c4b5fd", "#f0abfc", "#ffffff"];

const EFFECTS = [
  "fireworks",
  "confetti",
  "stars",
  "shockwave",
  "sparks",
  "spiral",
  "petals",
  "bubbles",
  "pixels",
  "lightning",
  "fan",
  "flower",
] as const;

type Effect = (typeof EFFECTS)[number];
type Shape = "dot" | "star" | "confetti" | "streak" | "petal" | "bubble" | "pixel";

type Particle = {
  id: string;
  shape: Shape;
  dx: number;
  dy: number;
  size: number;
  delay: number;
  duration: number;
  color: string;
  rot: number;
};

type Ring = {
  id: string;
  size: number;
  delay: number;
  duration: number;
  color: string;
};

type Bolt = {
  id: string;
  d: string;
  color: string;
  delay: number;
  duration: number;
  width: number;
};

type Burst = {
  id: number;
  x: number;
  y: number;
  radius: number;
  effect: Effect;
  particles: Particle[];
  rings: Ring[];
  bolts: Bolt[];
  spin: number;
  spinDuration: number;
  svgSize: number;
};

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)] ?? items[0] as T;
}

function makeParticle(
  shape: Shape,
  angle: number,
  distance: number,
  size: number,
  duration: number,
  delay: number,
  color: string,
  rot = 0,
): Particle {
  return {
    id: `${shape}-${Math.random().toString(36).slice(2)}`,
    shape,
    dx: Math.cos(angle) * distance,
    dy: Math.sin(angle) * distance,
    size,
    delay,
    duration,
    color,
    rot,
  };
}

function radialWave(
  count: number,
  shape: Shape,
  minDistance: number,
  maxDistance: number,
  radius: number,
  minSize: number,
  maxSize: number,
  minDuration: number,
  maxDuration: number,
  delayBase: number,
  colors: readonly string[],
): Particle[] {
  return Array.from({ length: count }, () =>
    makeParticle(
      shape,
      Math.random() * Math.PI * 2,
      radius * rand(minDistance, maxDistance),
      rand(minSize, maxSize),
      rand(minDuration, maxDuration),
      delayBase + rand(0, 70),
      pick(colors),
      rand(0, 360),
    ),
  );
}

function zigzagPath(angle: number, length: number): string {
  const steps = 7;
  const points: Array<[number, number]> = [[0, 0]];
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const px = -dy;
  const py = dx;
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    const jitter = index === steps ? 0 : rand(-0.13, 0.13) * length;
    points.push([dx * length * t + px * jitter, dy * length * t + py * jitter]);
  }
  return points.map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
}

function makeBurst(effect: Effect, x: number, y: number, radius: number): Omit<Burst, "id"> {
  let particles: Particle[] = [];
  let rings: Ring[] = [];
  let bolts: Bolt[] = [];
  let spin = 0;
  let spinDuration = 0;
  let svgSize = 0;

  if (effect === "fireworks") {
    particles = [
      ...radialWave(48, "dot", 0.25, 0.75, radius, 4, 8, 850, 1350, 0, COLORS),
      ...radialWave(30, "dot", 0.35, 1, radius, 3, 6, 850, 1350, 140, COLORS),
      ...radialWave(18, "dot", 0.55, 1.05, radius, 2, 5, 850, 1350, 280, COLORS),
    ];
    rings = [{ id: "fireworks-ring", size: radius * 2, delay: 0, duration: 850, color: "#67e8f9" }];
  } else if (effect === "confetti") {
    particles = Array.from({ length: 58 }, () =>
      makeParticle(
        "confetti",
        Math.random() * Math.PI * 2,
        radius * rand(0.25, 0.95),
        rand(7, 12),
        rand(1050, 1750),
        rand(0, 150),
        pick(COLORS),
        rand(-720, 720),
      ),
    ).map((particle) => ({ ...particle, dx: particle.dx * 1.2, dy: Math.abs(particle.dy) + radius * 0.55 }));
  } else if (effect === "stars") {
    particles = radialWave(38, "star", 0.25, 1.05, radius, 9, 18, 800, 1300, 0, STAR_COLORS);
  } else if (effect === "shockwave") {
    particles = radialWave(22, "dot", 0.85, 1.02, radius, 3, 6, 650, 950, 60, ["#67e8f9", "#f472b6", "#fde68a"]);
    rings = [
      { id: "ring-1", size: radius * 1.35, delay: 0, duration: 700, color: "#67e8f9" },
      { id: "ring-2", size: radius * 1.65, delay: 130, duration: 850, color: "#f472b6" },
      { id: "ring-3", size: radius * 1.95, delay: 260, duration: 1000, color: "#fde68a" },
    ];
  } else if (effect === "sparks") {
    particles = Array.from({ length: 62 }, () => {
      const angle = Math.random() * Math.PI * 2;
      return makeParticle(
        "streak",
        angle,
        radius * rand(0.35, 1.08),
        rand(9, 22),
        rand(520, 860),
        rand(0, 90),
        pick(SPARK_COLORS),
        (angle * 180) / Math.PI,
      );
    });
  } else if (effect === "spiral") {
    particles = [
      ...radialWave(28, "dot", 0.28, 0.75, radius, 4, 7, 950, 1300, 0, ["#22d3ee", "#a78bfa", "#f472b6"]),
      ...radialWave(28, "dot", 0.48, 1.02, radius, 3, 6, 950, 1300, 70, ["#67e8f9", "#f0abfc", "#fde68a"]),
    ];
    spin = rand(220, 320) * (Math.random() > 0.5 ? 1 : -1);
    spinDuration = 1250;
  } else if (effect === "petals") {
    particles = Array.from({ length: 40 }, () =>
      makeParticle(
        "petal",
        Math.random() * Math.PI * 2,
        radius * rand(0.2, 0.95),
        rand(13, 25),
        rand(1200, 1900),
        rand(0, 180),
        pick(PETAL_COLORS),
        rand(-360, 360),
      ),
    ).map((particle) => ({ ...particle, dx: particle.dx * 1.25, dy: Math.abs(particle.dy) + radius * 0.45 }));
  } else if (effect === "bubbles") {
    particles = Array.from({ length: 28 }, () =>
      makeParticle(
        "bubble",
        Math.random() * Math.PI * 2,
        radius * rand(0.25, 0.85),
        rand(12, 34),
        rand(1300, 2000),
        rand(0, 180),
        pick(BUBBLE_COLORS),
        0,
      ),
    ).map((particle) => ({ ...particle, dx: particle.dx * 0.8, dy: -Math.abs(particle.dy) - radius * 0.15 }));
  } else if (effect === "pixels") {
    particles = radialWave(56, "pixel", 0.25, 1.02, radius, 5, 11, 700, 1050, 0, COLORS).map((particle) => ({
      ...particle,
      rot: Math.round(particle.rot / 90) * 90,
    }));
  } else if (effect === "lightning") {
    particles = radialWave(28, "dot", 0.35, 0.95, radius, 2, 5, 500, 900, 0, LIGHTNING_COLORS);
    bolts = Array.from({ length: 5 }, (_, index) => {
      const angle = (index / 5) * Math.PI * 2 + rand(-0.3, 0.3);
      return {
        id: `bolt-${index}-${Math.random().toString(36).slice(2)}`,
        d: zigzagPath(angle, radius * rand(0.65, 1.05)),
        color: pick(LIGHTNING_COLORS),
        delay: rand(0, 160),
        duration: rand(480, 760),
        width: rand(1.5, 3),
      };
    });
    svgSize = Math.ceil(radius * 2.4);
    rings = [{ id: "lightning-ring", size: radius * 1.3, delay: 0, duration: 550, color: "#67e8f9" }];
  } else if (effect === "fan") {
    const count = 44;
    particles = Array.from({ length: count }, (_, index) => {
      const t = index / (count - 1);
      const angle = Math.PI * (0.08 + t * 0.84);
      const layer = index % 3;
      return makeParticle(
        "dot",
        angle,
        radius * (0.55 + layer * 0.16 + rand(0, 0.1)),
        rand(4, 7),
        rand(880, 1150),
        rand(0, 80),
        `hsl(${Math.round(t * 320)}, 92%, 62%)`,
        0,
      );
    });
  } else if (effect === "flower") {
    const outer = Array.from({ length: 12 }, (_, index) => {
      const angle = (index / 12) * Math.PI * 2 + rand(-0.04, 0.04);
      return makeParticle("petal", angle, radius * 0.95, rand(17, 24), 1050, 0, pick(PETAL_COLORS), (angle * 180) / Math.PI + 90);
    });
    const inner = Array.from({ length: 8 }, (_, index) => {
      const angle = (index / 8) * Math.PI * 2 + Math.PI / 8;
      return makeParticle("petal", angle, radius * 0.56, rand(13, 18), 1000, 80, pick(SPARK_COLORS), (angle * 180) / Math.PI + 90);
    });
    const center = Array.from({ length: 10 }, () =>
      makeParticle("dot", Math.random() * Math.PI * 2, radius * rand(0.16, 0.32), rand(4, 7), 850, 130, pick(STAR_COLORS)),
    );
    particles = [...outer, ...inner, ...center];
  }

  return { x, y, radius, effect, particles, rings, bolts, spin, spinDuration, svgSize };
}

function particleStyle(particle: Particle): CSSProperties {
  return {
    "--dx": `${particle.dx}px`,
    "--dy": `${particle.dy}px`,
    "--size": `${particle.size}px`,
    "--delay": `${particle.delay}ms`,
    "--duration": `${particle.duration}ms`,
    "--color": particle.color,
    "--rot": `${particle.rot}deg`,
  } as CSSProperties;
}

function renderParticle(particle: Particle) {
  return <span key={particle.id} className={`firework-particle shape-${particle.shape}`} style={particleStyle(particle)} />;
}

export function FireworksButton() {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const timerRef = useRef<number | null>(null);
  const lastEffectRef = useRef<Effect | null>(null);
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
    const pool = EFFECTS.filter((effect) => effect !== lastEffectRef.current);
    const effect = pick(pool);
    lastEffectRef.current = effect;
    const data = makeBurst(effect, rect.left + rect.width / 2, rect.top + rect.height / 2, radius);
    setBurst({ id: Date.now(), ...data });
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setBurst(null), 2500);
  }

  const particles = burst ? (
    burst.spin !== 0 ? (
      <span
        className="fireworks-swirl"
        style={{ "--turn": `${burst.spin}deg`, "--duration": `${burst.spinDuration}ms` } as CSSProperties}
      >
        {burst.particles.map(renderParticle)}
      </span>
    ) : (
      burst.particles.map(renderParticle)
    )
  ) : null;

  return (
    <>
      <button ref={buttonRef} type="button" className="fireworks-button" onClick={trigger}>
        Сделать что-то крутое
      </button>
      {burst ? (
        <div
          key={burst.id}
          className="fireworks-layer"
          data-effect={burst.effect}
          style={{ left: burst.x, top: burst.y }}
          aria-hidden="true"
        >
          {burst.rings.map((ring) => (
            <span
              key={ring.id}
              className="fireworks-ring"
              style={
                {
                  "--ring-size": `${ring.size}px`,
                  "--ring-color": ring.color,
                  "--delay": `${ring.delay}ms`,
                  "--duration": `${ring.duration}ms`,
                } as CSSProperties
              }
            />
          ))}
          {burst.bolts.length > 0 ? (
            <svg
              className="fireworks-svg"
              width={burst.svgSize}
              height={burst.svgSize}
              viewBox={`${-burst.svgSize / 2} ${-burst.svgSize / 2} ${burst.svgSize} ${burst.svgSize}`}
              style={{ left: -burst.svgSize / 2, top: -burst.svgSize / 2 }}
            >
              {burst.bolts.map((bolt) => (
                <path
                  key={bolt.id}
                  className="firework-bolt"
                  d={bolt.d}
                  pathLength={1}
                  style={
                    {
                      "--color": bolt.color,
                      "--width": `${bolt.width}px`,
                      "--delay": `${bolt.delay}ms`,
                      "--duration": `${bolt.duration}ms`,
                    } as CSSProperties
                  }
                />
              ))}
            </svg>
          ) : null}
          {particles}
        </div>
      ) : null}
    </>
  );
}
