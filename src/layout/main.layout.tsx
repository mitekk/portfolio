import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { LayoutContext } from "../context";
import type { Dims, GridSize } from "../context/layout";
import { MAX_WIDTH, TILE_GAP } from "../constants";
import { calculateDims, calculateTileSize } from "./mainLayoutMath";
import { useTheme } from "../hooks/useTheme";
import { ThemeToggle } from "../components/UI/ThemeToggle";

interface MainLayoutProps {
  children: ReactNode;
}

function computeLayout(): {
  tileSize: number;
  dims: Dims;
  gridSize: GridSize | undefined;
} {
  const tileSize = calculateTileSize(window.innerWidth);
  const dims = calculateDims(window.innerWidth, window.innerHeight, tileSize);
  const gridSize: GridSize | undefined =
    dims.cols > 0 && dims.rows > 0
      ? {
          width: Math.min(
            dims.cols * tileSize + (dims.cols - 1) * TILE_GAP,
            MAX_WIDTH,
          ),
          height: dims.rows * tileSize + (dims.rows - 1) * TILE_GAP,
        }
      : undefined;
  return { tileSize, dims, gridSize };
}

export function MainLayout({ children }: MainLayoutProps) {
  const [{ tileSize, dims, gridSize }, setLayout] = useState(computeLayout);
  const { theme, toggle } = useTheme();

  const handleResize = useCallback(() => {
    setLayout((prev) => {
      const next = computeLayout();
      if (
        prev.tileSize === next.tileSize &&
        prev.dims.rows === next.dims.rows &&
        prev.dims.cols === next.dims.cols
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [handleResize]);

  return (
    <LayoutContext.Provider value={{ dims, gridSize, tileSize }}>
      {/*
        Outside <main>, and first: <main> is h-dvh, overflow:hidden and centred, so a
        child would be clipped and would shift the centring — and `main > div` is the
        grid host that tests/grid-coverage.spec.ts and main.layout.test.tsx both pin.
        Nothing precedes #root in the body, so this is still the first focusable
        element on the page. Deliberately not gated on `gridSize`: a viewport too
        small to compute a grid is exactly when a keyboard visitor still needs it.
      */}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <main
        id="main-content"
        // The landmark, not a per-route scroll container: those remount on
        // `key={location.pathname}` and differ per route. tabIndex -1 so focus
        // actually lands here, rather than only moving the sequential-focus start.
        tabIndex={-1}
        style={{
          maxWidth: `${MAX_WIDTH}px`,
          width: "100%",
          margin: "0 auto",
          overflow: "hidden",
        }}
        className="h-dvh flex flex-col justify-center items-center bg-surround"
      >
        {gridSize && (
          <div
            style={{
              position: "relative",
              background: "var(--color-surface)",
              borderRadius: 3,
              width: "100%",
              height: "100%",
              overflow: "hidden",
            }}
          >
            {children}
          </div>
        )}
        <ThemeToggle theme={theme} toggle={toggle} />
      </main>
    </LayoutContext.Provider>
  );
}
