import { LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Gauge } from "@/components/app-icons";
import {
	agentAccountProviderFor,
	agentAccountProviderNames,
	useAgentAccounts,
	useAgentQuotas,
	type AgentAccountLimitWindow,
} from "../hooks/useAgentAccounts";
import { useAgentReadinessQuery, type AgentReadinessSnapshot } from "../hooks/useAgentReadinessQuery";
import { formatCountdown, groupAccounts, usedPercent } from "../lib/usage-limits";
import { formatRelativeTime } from "../lib/usage-format";
import { cn } from "../lib/utils";
import { useUiStore } from "../stores/ui-store";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

interface SubscriptionSummaryRow {
	id: string;
	name: string;
	detail: string;
	reset?: string;
	remainingPercent?: number;
	checkedAt?: string;
	stale?: boolean;
}

function describeNonAccountAgent(agent: AgentReadinessSnapshot, t: (key: string, fallback: string) => string): string {
	if (agent.installation.state === "not_installed") {
		return t("sidebar.agentStatusNotInstalled", "Not installed");
	}
	if (agent.authentication.state === "authorized" || agent.authentication.state === "configured") {
		return t("sidebar.agentLimitsNotReported", "Signed in · limits not reported");
	}
	if (agent.authentication.state === "unauthorized") {
		return t("sidebar.agentStatusSignIn", "Sign in required");
	}
	return t("sidebar.agentLimitsNotReportedShort", "Limits not reported by provider");
}

/**
 * Compact SVG icon trigger for the sidebar's bottom utility row.
 * Opens a menu showing live subscription allowances for Codex and Claude Code
 * alongside status rows for every other available agent.
 */
export function SidebarSubscriptionAllowance({
	className,
	tabIndex = 0,
	onOpenUsage,
}: {
	className?: string;
	tabIndex?: number;
	onOpenUsage?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const accounts = useAgentAccounts();
	const quotas = useAgentQuotas();
	const readiness = useAgentReadinessQuery();
	const openGlobalSettings = useUiStore((state) => state.openGlobalSettings);

	const grouped = groupAccounts(accounts.data ?? []);
	const accountRows: SubscriptionSummaryRow[] = grouped.flatMap(({ provider, accounts: providerAccounts }): SubscriptionSummaryRow[] => {
		const defaultAccount = providerAccounts.find((candidate) => candidate.default);
		if (!defaultAccount?.signedIn) return [];
		const providerName = agentAccountProviderNames[provider];
		const tightestWindow = defaultAccount.limits?.windows.reduce<AgentAccountLimitWindow | undefined>(
			(lowest, candidate) => {
				if (!lowest || usedPercent(candidate.usedPercent) > usedPercent(lowest.usedPercent)) return candidate;
				return lowest;
			},
			undefined,
		);
		if (!tightestWindow) {
			return [{
				id: `provider-${provider}`,
				name: providerName,
				detail: t("sidebar.providerSubscriptionAllowanceUnavailable", { provider: providerName, defaultValue: "{{provider}} limits unavailable" }),
				checkedAt: defaultAccount.limits?.fetchedAt,
				stale: Boolean(defaultAccount.problem || defaultAccount.problemKind),
			}];
		}
		const remaining = 100 - usedPercent(tightestWindow.usedPercent);
		const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 }).format(
			remaining / 100,
		);
		const reset = formatCountdown(tightestWindow.resetsAt, new Date(), i18n.language);
		return [{
			id: `provider-${provider}`,
			name: providerName,
				detail: t("sidebar.subscriptionAllowanceRemaining", {
				provider: providerName,
				window: tightestWindow.label,
				percent,
					defaultValue: "{{provider}} · {{window}}: {{percent}} remaining",
			}),
				reset: reset ? t("sidebar.subscriptionAllowanceReset", { value: reset, defaultValue: "Resets in {{value}}" }) : undefined,
			remainingPercent: remaining,
			checkedAt: defaultAccount.limits?.fetchedAt,
			stale: Boolean(defaultAccount.problem || defaultAccount.problemKind || accounts.error),
		}];
	});
	const readinessByAgent = new Map((readiness.data?.agents ?? []).map((agent) => [agent.id, agent]));
	const quotaAgents = new Set(["agy", "copilot", "cursor"]);
	const reportedQuotaAgents = new Set((quotas.data ?? []).map((quota) => quota.agent));
	const quotaNames: Record<string, string> = { agy: "Google Antigravity", copilot: "GitHub Copilot", cursor: "Cursor" };
	const quotaRows: SubscriptionSummaryRow[] = (quotas.data ?? []).flatMap((quota): SubscriptionSummaryRow[] => {
		const agent = readinessByAgent.get(quota.agent);
		const connected = agent && agent.installation.state !== "not_installed"
			&& (agent.authentication.state === "authorized" || agent.authentication.state === "configured");
		if (!quota.limits && !connected) return [];
		const name = agent?.label || quotaNames[quota.agent] || quota.agent;
		const tightest = quota.limits?.windows.reduce<AgentAccountLimitWindow | undefined>(
			(lowest, candidate) => !lowest || usedPercent(candidate.usedPercent) > usedPercent(lowest.usedPercent) ? candidate : lowest,
			undefined,
		);
		if (!tightest) {
			return [{
				id: `quota-${quota.agent}`,
				name,
				detail: agent ? describeNonAccountAgent(agent, t as (key: string, fallback: string) => string) : t("sidebar.agentLimitsNotReported", "Signed in · limits not reported"),
				checkedAt: quota.limits?.fetchedAt,
				stale: Boolean(quota.error),
			}];
		}
		const remaining = 100 - usedPercent(tightest.usedPercent);
		const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 }).format(remaining / 100);
		const reset = formatCountdown(tightest.resetsAt, new Date(), i18n.language);
		return [{
			id: `quota-${quota.agent}`,
			name,
				detail: t("sidebar.subscriptionAllowanceRemaining", { provider: name, window: tightest.label, percent, defaultValue: "{{provider}} · {{window}}: {{percent}} remaining" }),
				reset: reset ? t("sidebar.subscriptionAllowanceReset", { value: reset, defaultValue: "Resets in {{value}}" }) : undefined,
			remainingPercent: remaining,
			checkedAt: quota.limits?.fetchedAt,
			stale: Boolean(quota.error),
		}];
	});

	const coveredProviders = new Set(grouped.map((g) => g.provider));
	const otherAgentRows: SubscriptionSummaryRow[] = (readiness.data?.agents ?? [])
		.filter((agent) => {
			if (quotaAgents.has(agent.id) && reportedQuotaAgents.has(agent.id)) return false;
			const mapped = agentAccountProviderFor(agent.id);
			return (!mapped || !coveredProviders.has(mapped))
				&& agent.installation.state !== "not_installed"
				&& (agent.authentication.state === "authorized" || agent.authentication.state === "configured");
		})
		.map((agent) => ({
			id: `agent-${agent.id}`,
			name: agent.label || agent.id,
			detail: describeNonAccountAgent(agent, t as (key: string, fallback: string) => string),
		}));

	const allRows: SubscriptionSummaryRow[] =
		accountRows.length > 0 || quotaRows.length > 0 || otherAgentRows.length > 0
			? [...accountRows, ...quotaRows, ...otherAgentRows]
			: [{
				id: "unavailable",
				name: t("sidebar.subscriptionsHeading", "Agent subscriptions"),
				detail: accounts.error
						? t("sidebar.subscriptionAllowanceUnavailable", { defaultValue: "Subscription limits unavailable" })
						: t("sidebar.subscriptionAllowanceNoAccounts", { defaultValue: "No connected agents" }),
			}];

	const lowestRemaining = [...accountRows, ...quotaRows].reduce<number | undefined>((min, row) => {
		if (row.remainingPercent === undefined) return min;
		return min === undefined ? row.remainingPercent : Math.min(min, row.remainingPercent);
	}, undefined);

	const triggerLabel =
		lowestRemaining !== undefined
			? `${t("sidebar.subscriptionsHeading", "Agent subscriptions")} (${lowestRemaining}%)`
			: t("sidebar.subscriptionsHeading", "Agent subscriptions");

	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger asChild>
					<DropdownMenuTrigger asChild>
						<button
							aria-label={triggerLabel}
							className={cn(
								"inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-interactive-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-icon-md",
								className,
							)}
							data-testid="sidebar-subscription-trigger"
							tabIndex={tabIndex}
							type="button"
						>
							<span className="relative z-[1] grid place-items-center">
								{accounts.isLoading && !accounts.data ? (
									<LoaderCircle
										aria-hidden="true"
										className="size-icon-sm animate-spin motion-reduce:animate-none"
									/>
								) : (
									<Gauge aria-hidden="true" />
								)}
							</span>
						</button>
					</DropdownMenuTrigger>
				</TooltipTrigger>
				<TooltipContent>{triggerLabel}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent
				side="top"
				align="end"
				sideOffset={8}
				collisionPadding={8}
				className="flex max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-72 flex-col overflow-hidden p-1.5"
				data-testid="sidebar-subscription-menu"
			>
				<div className="shrink-0 px-2 py-1 text-[11px] font-medium text-muted-foreground">
					{t("sidebar.subscriptionsHeading", "Agent subscriptions")}
				</div>
				{accounts.isLoading && !accounts.data ? (
					<div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground" role="status">
						<LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
						<span>{t("common.loading")}</span>
					</div>
				) : (
					<div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain py-0.5" data-testid="sidebar-subscription-list">
						{allRows.map((row) => {
							const checkedAt = row.checkedAt
								? row.stale
									? t("usage.limits.staleFrom", {
										value: formatRelativeTime(row.checkedAt, new Date(), i18n.language),
									})
									: t("usage.limits.checked", {
										value: formatRelativeTime(row.checkedAt, new Date(), i18n.language),
									})
								: undefined;
							return (
								<div
									key={row.id}
									className="flex shrink-0 flex-col gap-1 rounded-md px-2 py-1.5 text-xs"
									data-testid="sidebar-subscription-allowance"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="font-medium text-foreground">{row.name}</span>
										{row.remainingPercent !== undefined ? (
											<span className="tabular-nums text-muted-foreground">
												{row.remainingPercent}%
											</span>
										) : null}
									</div>
									{row.remainingPercent !== undefined ? (
										<div className="h-1 w-full overflow-hidden rounded-full bg-muted">
											<div
												className={cn(
													"h-full rounded-full transition-all",
													row.remainingPercent <= 15
														? "bg-destructive"
														: row.remainingPercent <= 35
															? "bg-warning"
															: "bg-primary",
												)}
												style={{ width: `${Math.max(0, Math.min(100, row.remainingPercent))}%` }}
											/>
										</div>
									) : null}
									<span className="text-[11px] text-muted-foreground">
										{[row.detail, row.reset].filter(Boolean).join(" · ")}
									</span>
									{checkedAt ? (
										<span className="text-[10px] text-muted-foreground/75">{checkedAt}</span>
									) : null}
								</div>
							);
						})}
					</div>
				)}
				<DropdownMenuSeparator className="shrink-0" />
				{onOpenUsage ? (
					<DropdownMenuItem className="shrink-0" onSelect={onOpenUsage}>
						{t("usage.title")}
					</DropdownMenuItem>
				) : null}
				<DropdownMenuItem className="shrink-0" onSelect={() => openGlobalSettings("harness")}>
					{t("usage.limits.openSettings")}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
