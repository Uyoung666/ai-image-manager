import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AboutAuthor } from "@/components/about/about-author";
import { AboutDependencies } from "@/components/about/about-dependencies";
import { AboutGallery } from "@/components/about/about-gallery";
import { siteAt, sites } from "@/content/inspiration";
import { UiPreferencesContext } from "@/contexts/ui-preferences-context";
import { InspirationPage } from "@/routes/inspiration";
import { Route } from "@/routes/settings.about";

const DEPENDENCIES_LABEL = /settingsDependencies/;

const mocks = vi.hoisted(() => ({
  version: vi.fn(),
  confetti: vi.fn(),
  open: vi.fn(),
  navigate: vi.fn(),
  error: vi.fn(),
  back: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/ipc/manager", () => ({
  ipc: { client: { app: { appVersion: mocks.version } } },
}));
vi.mock("@/hooks/useRouteScrollRestoration", () => ({
  useRouteScrollRestoration: () => undefined,
}));
vi.mock("@/components/about/about-crowd", () => ({ default: () => <div /> }));
vi.mock("@/components/ConfettiOverlay", () => ({
  ConfettiOverlay: mocks.confetti,
}));
vi.mock("@/components/SignatureOverlay", () => ({
  SignatureOverlay: () => null,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ history: { back: mocks.back, canGoBack: () => true } }),
  useLocation: ({
    select,
  }: {
    select: (location: {
      state: { __TSR_key: string; inspirationFromAbout: boolean };
    }) => unknown;
  }) =>
    select({ state: { __TSR_key: "about-entry", inspirationFromAbout: true } }),
}));
vi.mock("@/actions/shell", () => ({ openExternalLink: mocks.open }));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));
vi.mock("@/contexts/BrowseSessionContext", () => ({
  useBrowseSession: () => ({
    getSession: () => ({ lastClickedIdx: 0 }),
    saveSession: mocks.save,
  }),
}));
afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem("inspiration.guide.gallery", "seen");
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    }
  );
  localStorage.setItem("inspiration.guide.space", "seen");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    }
  );
  mocks.open.mockResolvedValue(undefined);
  mocks.version.mockResolvedValue("2.2.2");
  mocks.confetti.mockReturnValue(null);
});

describe("about gallery", () => {
  it("dismisses a first-use guide with Escape before navigating back", () => {
    localStorage.removeItem("inspiration.guide.space");
    const view = render(<InspirationPage />);
    expect(screen.getByTestId("space-guide")).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.back).not.toHaveBeenCalled();
    expect(screen.queryByTestId("space-guide")).toBeNull();
    view.unmount();
    render(<InspirationPage />);
    expect(screen.queryByTestId("space-guide")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.back).toHaveBeenCalledOnce();
  });
  function gallery() {
    render(
      <UiPreferencesContext.Provider
        value={{ reduceMotion: true, setReduceMotion: async () => undefined }}
      >
        <AboutGallery />
      </UiPreferencesContext.Provider>
    );
    return within(screen.getByTestId("about-gallery"));
  }
  it("centers a side cover without opening it and keeps the selected link accessible offline", () => {
    const row = gallery();
    const cards = row.getAllByRole("button");
    expect(cards).toHaveLength(5);
    fireEvent.mouseEnter(cards[3]);
    expect(cards[2]).toHaveAttribute("aria-current", "true");
    fireEvent.click(cards[3]);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(cards[3]).toHaveAttribute("aria-current", "true");
    const image = cards[3].querySelector("img");
    if (!image) {
      throw new Error("Missing cover");
    }
    fireEvent.error(image);
    expect(cards[3]).toHaveTextContent("Unsplash");
    fireEvent.click(cards[3]);
    expect(mocks.open).toHaveBeenCalledWith("https://unsplash.com/t/nature");
    fireEvent.click(screen.getByTestId("inspiration-more"));
    expect(mocks.save).toHaveBeenCalledWith("/settings/about/about-entry", {
      lastClickedIdx: 1,
    });
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: "/inspiration" })
    );
  });
  it("wraps keyboard focus and opens only on activation", async () => {
    const user = userEvent.setup();
    const row = gallery();
    row.getAllByRole("button")[2].focus();
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toHaveAttribute("data-site", "nasa");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAttribute("data-site", "behance");
    expect(mocks.open).not.toHaveBeenCalled();
    await user.keyboard("{Enter} ");
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.open).toHaveBeenCalledWith(sites[0].url);
    expect(siteAt(2 * sites.length)).toBe(sites[0]);
    expect(siteAt(-sites.length - 1)).toBe(sites.at(-1));
  });
  it("filters by theme or category, handles external failures and returns with Escape", async () => {
    render(<InspirationPage />);
    const list = within(screen.getByTestId("inspiration-sites"));
    expect(list.getAllByRole("button")).toHaveLength(11);
    const heading = screen.getByRole("heading", { name: "inspiration.browse" });
    heading.scrollIntoView = vi.fn();
    fireEvent.click(
      screen.getByRole("button", { name: "inspiration.collection.light" })
    );
    expect(list.getAllByRole("button")).toHaveLength(3);
    expect(list.getByText("NASA Webb")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "inspiration.category.art" })
    );
    expect(list.getAllByRole("button")).toHaveLength(3);
    mocks.open.mockRejectedValueOnce(new Error("failed"));
    fireEvent.click(list.getByText("The Met"));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith("aboutOpenFailed")
    );
    fireEvent.click(
      screen.getByRole("button", { name: "inspiration.category.all" })
    );
    expect(list.getAllByRole("button")).toHaveLength(11);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.back).toHaveBeenCalledOnce();
  });
  it("applies reduced motion to both gallery and author", () => {
    const { container } = render(
      <UiPreferencesContext.Provider
        value={{ reduceMotion: true, setReduceMotion: async () => undefined }}
      >
        <AboutGallery />
        <AboutAuthor />
      </UiPreferencesContext.Provider>
    );
    expect(
      container.querySelectorAll('[data-reduced-motion="true"]')
    ).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Uyoung · aboutAuthorHint" })
    ).toBeVisible();
  });
});

describe("about author", () => {
  it("shows a greeting on hover and returns to the author name on leave", () => {
    render(<AboutAuthor />);
    const author = screen.getByRole("button", {
      name: "Uyoung · aboutAuthorHint",
    });
    fireEvent.mouseEnter(author);
    expect(author).toHaveAttribute("data-message", "greeting");
    expect(author).toHaveAccessibleName(
      "aboutAuthorGreeting · aboutAuthorHint"
    );
    fireEvent.click(author);
    expect(author).toHaveAttribute("data-message", "message");
    fireEvent.mouseLeave(author);
    expect(author).toHaveAttribute("data-message", "name");
  });

  it("supports keyboard greeting and message changes without leaving the page", async () => {
    const user = userEvent.setup();
    render(<AboutAuthor />);
    const author = screen.getByRole("button", {
      name: "Uyoung · aboutAuthorHint",
    });
    await user.tab();
    expect(author).toHaveFocus();
    expect(author).toHaveAttribute("data-message", "greeting");
    await user.keyboard("{Enter}");
    expect(author).toHaveAccessibleName("aboutAuthorMessage · aboutAuthorHint");
    await user.keyboard(" ");
    expect(author).toHaveAttribute("data-message", "greeting");
    await user.tab();
    expect(author).toHaveAttribute("data-message", "name");
  });
});

it("keeps the version easter egg and shows dependencies without expanding", async () => {
  const Page = Route.options.component;
  if (!Page) {
    throw new Error("About route is missing");
  }
  const { container } = render(<Page />);
  expect(container.querySelector(".about-product")).toBeVisible();
  await screen.findByText("2.2.2");
  const version = screen.getByRole("button", { name: "settingsVersion" });
  for (let i = 0; i < 6; i++) {
    fireEvent.click(version);
  }
  expect(mocks.confetti.mock.lastCall?.[0].active).toBe(false);
  fireEvent.click(version);
  expect(mocks.confetti.mock.lastCall?.[0].active).toBe(true);
  const deps = within(screen.getByRole("region", { name: DEPENDENCIES_LABEL }));
  expect(deps.getByRole("heading")).toHaveTextContent("(14)");
  expect(deps.queryByRole("button", { name: DEPENDENCIES_LABEL })).toBeNull();
  const lists = deps.getAllByRole("list");
  expect(lists).toHaveLength(2);
  for (const list of lists) {
    expect(within(list).getAllByRole("listitem")).toHaveLength(7);
  }
  const labels = deps.getAllByRole("listitem").map((item) => item.textContent);
  expect(new Set(labels).size).toBe(14);
  expect(labels).toContain("Electron v41");
  expect(labels).toContain("GSAP v3");
});

it("pauses and resumes the dependency rows from the keyboard", async () => {
  const user = userEvent.setup();
  render(<AboutDependencies />);
  const toggle = screen.getByRole("button", { name: "pause" });
  await user.tab();
  expect(toggle).toHaveFocus();
  await user.keyboard(" ");
  expect(toggle).toHaveAccessibleName("play");
  await user.keyboard("{Enter}");
  expect(toggle).toHaveAccessibleName("pause");
});

it("shows a single complete static list when the app reduces motion", () => {
  render(
    <UiPreferencesContext.Provider
      value={{ reduceMotion: true, setReduceMotion: async () => undefined }}
    >
      <AboutDependencies />
    </UiPreferencesContext.Provider>
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getAllByRole("list", { hidden: true })).toHaveLength(1);
  expect(screen.getAllByRole("listitem")).toHaveLength(14);
});
