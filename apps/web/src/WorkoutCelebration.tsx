import { useEffect, useRef, useState } from "react";
import { FireworksLayer, makeBurst, type Burst } from "./FireworksButton";

export function WorkoutCelebration({
  workoutId,
  onDone,
}: {
  workoutId: string;
  onDone: () => void;
}) {
  const [burst, setBurst] = useState<Burst | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let timer: number | null = null;
    let frame1 = 0;
    let frame2 = 0;
    setBurst(null);

    const start = () => {
      const element = document.querySelector<HTMLElement>(`[data-workout-id="${workoutId}"]`);
      if (!element) return;
      element.scrollIntoView({ block: "nearest", behavior: "auto" });
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const radius = Math.max(rect.width * 0.45, rect.height * 0.9);
      const data = makeBurst("fireworks", rect.left + rect.width / 2, rect.top + rect.height / 2, radius);
      setBurst({ id: Date.now(), ...data });
    };

    frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(start);
    });
    timer = window.setTimeout(() => {
      setBurst(null);
      onDoneRef.current();
    }, 2500);

    return () => {
      window.cancelAnimationFrame(frame1);
      window.cancelAnimationFrame(frame2);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [workoutId]);

  if (!burst) return null;

  return (
    <>
      <FireworksLayer burst={burst} />
      <div
        className="workout-celebration-label"
        style={{ left: burst.x, top: burst.y - burst.radius * 0.15 }}
      >
        Что-то крутое
      </div>
    </>
  );
}
