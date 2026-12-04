import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAccount, AgentQuota } from "../hooks/useAgentAccounts";
import type { AgentReadiness } from "../hooks/useAgentReadinessQuery";
import { agentReadiness } from "../test/agent-readiness-fixtures";
import { useUiStore } from "../stores/ui-store";
import { TooltipProvider } from "./ui/tooltip";
import { SidebarSubscriptionAllowance } from "./SidebarSubscriptionAllowance";

const accountsState = vi.hoisted(() => ({
	current: { data: undefined as AgentAccount[] | undefined, isLoading: true, error: null as unknown },
}));

const readinessState = vi.hoisted(() => ({
	current: { data: { agents: [] } as AgentReadiness | undefined, isLoading: false, error: null as unknown },
}));

const quotasState = vi.hoisted(() => ({
	current: { data: [] as AgentQuota[], isLoading: false, error: null as unknown },
}));

vi.mock("../hooks/useAgentAccounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../hooks/useAgentAccounts")>()),
	agentAccountProviderNames: { claude: "Claude Code", codex: "Codex" },
	useAgentAccounts: () => accountsState.current,
	useAgentQuotas: () => quotasState.current,
}));

vi.mock("../hooks/useAgentReadinessQuery", async (importOriginal) => ({
	...(await importOriginal<typeof import("../hooks/useAgentReadinessQuery")>()),
	useAgentReadinessQuery: () => readinessState.current,
}));

function renderAllowance() {
	return render(
		<TooltipProvider>
			<SidebarSubscriptionAllowance />
		</TooltipProvider>,
	);
}

describe("SidebarSubscriptionAllowance", () => {
	afterEach(cleanup);
	beforeEach(() => {
		accountsState.current = { data: undefined, isLoading: true, error: null };
		readinessState.current = { data: { agents: [] }, isLoading: false, error: null };
		quotasState.current = { data: [], isLoading: false, error: null };
		useUiStore.setState({ settingsModal: null });
	});

	it("renders a compact SVG icon trigger and shows loading inside the menu while reading limits", async () => {
		const user = userEvent.setup();
		renderAllowance();
		const trigger = screen.getByTestId("sidebar-subscription-trigger");
		expect(trigger.querySelector("svg")).not.toBeNull();

		await user.click(trigger);
		expect(screen.getByRole("status")).toHaveTextContent("Loading");
	});

	it("shows connected providers' quota rows and keeps the menu scrollable", async () => {
		const user = userEvent.setup();
		accountsState.current = {
			isLoading: false,
			error: null,
			data: [
				{
					id: "codex-device",
					kind: "subscription",
					provider: "codex",
					default: true,
					device: true,
					signedIn: true,
					loggedIn: true,
					limits: {
						fetchedAt: new Date().toISOString(),
						windows: [
							{
								id: "session",
								label: "Session (5h)",
								usedPercent: 25,
								resetsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
							},
							{ id: "weekly", label: "Weekly", usedPercent: 10 },
						],
					},
				},
				{
					id: "claude-device",
					kind: "subscription",
					provider: "claude",
					default: true,
					device: true,
					signedIn: true,
					loggedIn: true,
					limits: {
						fetchedAt: new Date().toISOString(),
						windows: [{ id: "weekly", label: "Weekly", usedPercent: 80 }],
					},
				},
			],
		};
		readinessState.current = {
			isLoading: false,
			error: null,
			data: {
				agents: [agentReadiness("codex", "Codex"), agentReadiness("agy", "Google Antigravity"), agentReadiness("copilot", "GitHub Copilot"), agentReadiness("cursor", "Cursor"), agentReadiness("opencode", "OpenCode", { installation: "not_installed", authentication: "unauthorized" })],
			},
		};
		quotasState.current = {
			isLoading: false,
			error: null,
			data: [
				{ agent: "agy", limits: { fetchedAt: new Date().toISOString(), windows: [{ id: "weekly", label: "Weekly", usedPercent: 40 }] } },
				{ agent: "copilot", plan: "individual", limits: { fetchedAt: new Date().toISOString(), windows: [{ id: "premium", label: "Premium requests", usedPercent: 75 }] } },
				{ agent: "cursor", limits: { fetchedAt: new Date().toISOString(), windows: [{ id: "total", label: "Included usage", usedPercent: 10 }] } },
			],
		};

		renderAllowance();
		const trigger = screen.getByTestId("sidebar-subscription-trigger");
		expect(trigger).toHaveAttribute("aria-label", expect.stringContaining("20%"));

		await user.click(trigger);
		const menu = screen.getByTestId("sidebar-subscription-menu");
		expect(menu.className).toContain("overflow-hidden");
		expect(menu.className).toContain("max-h-");
		expect(screen.getByTestId("sidebar-subscription-list").className).toContain("overflow-y-auto");
		const rows = screen.getAllByTestId("sidebar-subscription-allowance");
		expect(rows).toHaveLength(5);
		expect(rows[0]).toHaveTextContent("Codex");
		expect(rows[0]).toHaveTextContent("75%");
		expect(rows[1]).toHaveTextContent("Claude Code");
		expect(rows[1]).toHaveTextContent("20%");
		expect(rows[2]).toHaveTextContent("Google Antigravity");
		expect(rows[2]).toHaveTextContent("60%");
		expect(rows[3]).toHaveTextContent("GitHub Copilot");
		expect(rows[3]).toHaveTextContent("25%");
		expect(rows[4]).toHaveTextContent("Cursor");
		expect(rows[4]).toHaveTextContent("90%");
		expect(screen.queryByText("OpenCode")).not.toBeInTheDocument();

		await user.click(screen.getByRole("menuitem"));
		expect(useUiStore.getState().settingsModal).toMatchObject({ scope: "global", section: "harness" });
	});

	it("hides disconnected agents and does not invent allowance percentages", async () => {
		const user = userEvent.setup();
		accountsState.current = { data: [], isLoading: false, error: null };
		readinessState.current = {
			isLoading: false,
			error: null,
			data: {
				agents: [agentReadiness("gemini", "Gemini CLI", { authentication: "unauthorized" }), agentReadiness("opencode", "OpenCode", { installation: "not_installed", authentication: "unauthorized" })],
			},
		};
		renderAllowance();
		await user.click(screen.getByTestId("sidebar-subscription-trigger"));
		expect(screen.queryByTestId("sidebar-subscription-allowance")).not.toBeInTheDocument();
		expect(screen.queryByText("OpenCode")).not.toBeInTheDocument();
		expect(screen.queryByText(/% left/)).not.toBeInTheDocument();
	});

	it("shows fallback message when offline with no agents", async () => {
		const user = userEvent.setup();
		accountsState.current = { data: [], isLoading: false, error: new Error("offline") };
		renderAllowance();
		await user.click(screen.getByTestId("sidebar-subscription-trigger"));
		expect(screen.getByTestId("sidebar-subscription-allowance")).toHaveTextContent("Subscription limits unavailable");
	});
});
