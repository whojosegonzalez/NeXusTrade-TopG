import { useLayoutEffect, useState } from "react";

/**
 * Tracks an element's width so an SVG can draw in real pixels. Without ResizeObserver (as in
 * tests) the fallback width stays.
 */
export function useElementWidth(fallbackWidth: number): {
  readonly width: number;
  readonly ref: (element: HTMLDivElement | null) => void;
} {
  const [width, setWidth] = useState(fallbackWidth);
  const [element, setElement] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = (measured: number) => {
      if (measured > 0) setWidth(Math.round(measured));
    };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return { width, ref: setElement };
}
