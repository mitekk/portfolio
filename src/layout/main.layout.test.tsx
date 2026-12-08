import { render, screen, waitFor } from "@testing-library/react";
import { useContext } from "react";
import { MAX_TILE, MIN_TILE, MOBILE_MIN_TILE } from "../constants";
import { calculateDims, calculateTileSize } from "./mainLayoutMath";

describe("calculateTileSize", () => {
  test("returns MOBILE_MIN_TILE at width 320", () => {
    expect(calculateTileSize(320)).toBe(MOBILE_MIN_TILE);
  });

  test("returns an interpolated size between 20 and 50 at width 760", () => {
    const tileSize = calculateTileSize(760);

    expect(tileSize).toBeGreaterThanOrEqual(MOBILE_MIN_TILE);
    expect(tileSize).toBeLessThanOrEqual(MIN_TILE);
  });

  test("returns MIN_TILE at width 1200", () => {
    expect(calculateTileSize(1200)).toBe(MIN_TILE);
  });

  test("returns value above MIN_TILE once scale-up region progresses", () => {
    expect(calculateTileSize(1231)).toBeGreaterThan(MIN_TILE);
  });

  test("returns MAX_TILE at width 1800", () => {
    expect(calculateTileSize(1800)).toBe(MAX_TILE);
  });

  test("caps at MAX_TILE above 1800", () => {
    expect(calculateTileSize(3000)).toBe(MAX_TILE);
  });
});

describe("calculateDims", () => {
  test("rows and cols are multiples of 4", () => {
    const dims = calculateDims(1365, 777, 53);

    expect(dims.cols % 4).toBe(0);
    expect(dims.rows % 4).toBe(0);
  });
});

describe("MainLayout render gate", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    localStorage.clear();
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doUnmock("./mainLayoutMath");
  });

  test("children are hidden when grid size is not computed", async () => {
    vi.doMock("./mainLayoutMath", async () => {
      const actual =
        await vi.importActual<typeof import("./mainLayoutMath")>(
          "./mainLayoutMath",
        );

      return {
        ...actual,
        calculateTileSize: vi.fn(() => 50),
        calculateDims: vi.fn(() => ({ rows: 0, cols: 0 })),
      };
    });

    const { MainLayout } = await import("./main.layout");

    render(
      <MainLayout>
        <div>child-content</div>
      </MainLayout>,
    );

    expect(screen.queryByText("child-content")).not.toBeInTheDocument();
  });

  test("renders ThemeToggle button", async () => {
    vi.doMock("./mainLayoutMath", async () => {
      const actual =
        await vi.importActual<typeof import("./mainLayoutMath")>(
          "./mainLayoutMath",
        );
      return {
        ...actual,
        calculateTileSize: vi.fn(() => 50),
        calculateDims: vi.fn(() => ({ rows: 8, cols: 12 })),
      };
    });

    const { MainLayout } = await import("./main.layout");

    render(
      <MainLayout>
        <div />
      </MainLayout>,
    );
    expect(
      screen.getByRole("button", { name: "Toggle theme" }),
    ).toBeInTheDocument();
  });

  test("children appear and layout context is available once grid size exists", async () => {
    vi.doMock("./mainLayoutMath", async () => {
      const actual =
        await vi.importActual<typeof import("./mainLayoutMath")>(
          "./mainLayoutMath",
        );

      return {
        ...actual,
        calculateTileSize: vi.fn(() => 50),
        calculateDims: vi.fn(() => ({ rows: 8, cols: 12 })),
      };
    });

    const { MainLayout } = await import("./main.layout");
    const { LayoutContext } = await import("../context/layout");

    const Consumer = () => {
      const { dims, tileSize, gridSize } = useContext(LayoutContext);

      return (
        <div>
          {`dims:${dims.rows}x${dims.cols};tile:${tileSize};grid:${gridSize ? `${gridSize.width}x${gridSize.height}` : "none"}`}
        </div>
      );
    };

    const { container } = render(
      <MainLayout>
        <Consumer />
      </MainLayout>,
    );

    await waitFor(() => {
      expect(screen.getByText(/dims:8x12;tile:50;grid:/)).toBeInTheDocument();
    });

    const shellHost = container.querySelector("main > div");
    expect(shellHost).toHaveStyle({ width: "100%", height: "100%" });
  });
});

describe("MainLayout skip link", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    localStorage.clear();
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doUnmock("./mainLayoutMath");
  });

  const mockDims = (rows: number, cols: number) =>
    vi.doMock("./mainLayoutMath", async () => {
      const actual =
        await vi.importActual<typeof import("./mainLayoutMath")>(
          "./mainLayoutMath",
        );

      return {
        ...actual,
        calculateTileSize: vi.fn(() => 50),
        calculateDims: vi.fn(() => ({ rows, cols })),
      };
    });

  test("<main> is a focusable skip target", async () => {
    mockDims(8, 12);
    const { MainLayout } = await import("./main.layout");

    const { container } = render(
      <MainLayout>
        <div />
      </MainLayout>,
    );

    const main = container.querySelector("main")!;
    expect(main.id).toBe("main-content");
    // Without tabIndex the fragment only moves the sequential-focus start point;
    // focus itself stays where it was, so the link looks broken to a screen reader.
    expect(main.getAttribute("tabindex")).toBe("-1");
  });

  /**
   * Outside <main>, and before it. <main> is h-dvh, overflow:hidden and centred,
   * so a child would be clipped and would shift the centring — and both
   * tests/grid-coverage.spec.ts and the render-gate case above take `main > div`
   * to be the grid host.
   */
  test("renders before <main>, not inside it", async () => {
    mockDims(8, 12);
    const { MainLayout } = await import("./main.layout");

    const { container } = render(
      <MainLayout>
        <div />
      </MainLayout>,
    );

    const link = screen.getByRole("link", { name: "Skip to main content" });
    expect(link).toHaveAttribute("href", "#main-content");
    expect(link.closest("main")).toBeNull();

    const main = container.querySelector("main")!;
    expect(
      link.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // The grid gate hides the children, not the shell. A viewport too small to
  // compute a grid is exactly when a keyboard visitor still needs the link.
  test("is present even when no grid size could be computed", async () => {
    mockDims(0, 0);
    const { MainLayout } = await import("./main.layout");

    render(
      <MainLayout>
        <div>child-content</div>
      </MainLayout>,
    );

    expect(screen.queryByText("child-content")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Skip to main content" }),
    ).toBeInTheDocument();
  });
});
