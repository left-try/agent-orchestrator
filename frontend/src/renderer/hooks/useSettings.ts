/**
 * Daemon-owned user preferences.
 *
 * Read from and written to the daemon rather than held in the renderer, because
 * `ao spawn`, mobile, and headless spawns resolve the same value. A preference
 * kept in one client would look correct in Settings and disagree with the others.
 */

import { type Query, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../../api/schema";
import { apiClient, apiErrorMessage } from "../lib/api-client";
import { clientForHost } from "../lib/host-clients";
import type { SessionMode } from "../types/workspace";

/** `disabledModels` lists the models pickers leave out; empty or unset means every catalog model. */
export type HarnessDefault = Pick<components["schemas"]["HarnessDefault"], "disabledModels">;

export type KanbanColumnId = "backlog" | "building" | "validating" | "needs_review" | "ready" | "done";

export interface KanbanColumnPreference {
	id: KanbanColumnId;
	enabled: boolean;
	label?: string;
}

export interface KanbanSettings {
	moveMergedToDone: boolean;
	columns: KanbanColumnPreference[];
}

export const DEFAULT_KANBAN_COLUMNS: readonly KanbanColumnPreference[] = [
	{ id: "backlog", enabled: false },
	{ id: "building", enabled: true },
	{ id: "validating", enabled: true },
	{ id: "needs_review", enabled: true },
	{ id: "ready", enabled: true },
	{ id: "done", enabled: true },
];

export function defaultKanbanSettings(): KanbanSettings {
	return {
		moveMergedToDone: true,
		columns: DEFAULT_KANBAN_COLUMNS.map((column) => ({ ...column })),
	};
}

const VALID_KANBAN_COLUMN_IDS = new Set<KanbanColumnId>(
	DEFAULT_KANBAN_COLUMNS.map((column) => column.id),
);

export function normalizeKanbanSettings(input?: Partial<KanbanSettings> | null): KanbanSettings {
	const defaults = defaultKanbanSettings();
	if (!input) return defaults;
	const seen = new Set<KanbanColumnId>();
	const columns: KanbanColumnPreference[] = [];
	for (const entry of input.columns ?? []) {
		if (!entry || !VALID_KANBAN_COLUMN_IDS.has(entry.id) || seen.has(entry.id)) continue;
		seen.add(entry.id);
		const label = entry.label?.trim();
		columns.push({
			id: entry.id,
			enabled: Boolean(entry.enabled),
			...(label ? { label } : {}),
		});
	}
	for (const fallback of DEFAULT_KANBAN_COLUMNS) {
		if (seen.has(fallback.id)) continue;
		columns.push({ ...fallback });
	}
	return {
		moveMergedToDone: input.moveMergedToDone ?? defaults.moveMergedToDone,
		columns,
	};
}

export const settingsQueryKey = ["settings"] as const;

export interface Settings {
	harnessDefaults?: Record<string, HarnessDefault>;
	/** Applies to sessions created from now on; never to an existing one. */
	defaultSessionMode: SessionMode;
	/** Agents that can run in chat mode today. Empty means chat is unavailable. */
	chatHarnesses: string[];
	/** Deployment client identity (AO_CLIENT); empty when unset. */
	client: string;
	/** Whether the local offering is available on this daemon. */
	localEnabled: boolean;
	/** Whether the cloud offering is available: on for everyone with a configured control plane. */
	cloudEnabled: boolean;
	/** Cloud control plane base URL; empty when cloud is not configured. */
	cloudControlPlaneUrl: string;
	/** Whether the daemon's AO_TRACKER_INTAKE gate is on. Off hides intake controls. */
	trackerIntakeEnabled: boolean;
	/** Idle open sessions move to a harness release installed while they ran. */
	versionRefresh?: boolean;
	/** New chat sessions get tools to drive desktop apps through Cua Driver. */
	computerUse?: boolean;
	/** Orchestrator attribution beta: new sessions credit Orchestrator on commits and PRs. */
	commitAttribution?: boolean;
	/** Every agent gets the user's skills it does not load itself. */
	skillSharing?: boolean;
	/** Days an archived session with a released worktree is kept before the daemon deletes it; 0 keeps it. */
	sessionRetentionDays?: number;
	accountHandoff?: boolean;
	/** Board column visibility, ordering, labels, and merged-PR routing. */
	kanban?: KanbanSettings;
}

const settingsReadTimeoutMs = 10_000;

function mapSettingsResponse(data?: Partial<components["schemas"]["SettingsResponse"]>): Settings {
	return {
		defaultSessionMode: (data?.defaultSessionMode ?? "tui") as SessionMode,
		harnessDefaults: data?.harnessDefaults ?? {},
		chatHarnesses: data?.chatHarnesses ?? [],
		client: data?.client ?? "",
		// Offering gates fail closed for cloud and open for local, so a daemon
		// that predates them behaves like a plain local install.
		localEnabled: data?.localEnabled ?? true,
		cloudEnabled: data?.cloudEnabled ?? false,
		cloudControlPlaneUrl: data?.cloudControlPlaneUrl ?? "",
		trackerIntakeEnabled: data?.trackerIntakeEnabled ?? false,
		// A daemon that predates the setting never moves sessions.
		versionRefresh: data?.versionRefresh ?? false,
		// A daemon that predates the setting never adds the instruction.
		computerUse: data?.computerUse ?? false,
		// Absent on a daemon that predates retention, which keeps every session.
		sessionRetentionDays: data?.sessionRetentionDays,
		accountHandoff: data?.accountHandoff ?? false,
		kanban: normalizeKanbanSettings(data?.kanban),
	};
}

// Settings gate the cloud sign-in UI, so this query must recover from a
// transient startup failure. The daemon can still be booting on first fetch
// ("AO daemon is starting"); without a refetch the whole cloud offering stays
// hidden until a manual reload. Poll like the workspace query so it self-heals
// once the daemon is ready.
const settingsRefetchInterval = 15_000;

function settingsQueryOptions(hostId?: string) {
	return {
		queryKey: hostId ? ["settings", hostId] : settingsQueryKey,
		retry: 5,
		queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Settings> => {
			// Bound this SQLite read so a stalled daemon request cannot keep the
			// settings surface loading until the app restarts.
			const client = hostId ? clientForHost(hostId) : apiClient;
			if (typeof client?.GET !== "function") {
				return mapSettingsResponse(undefined);
			}
			const response = await client.GET("/api/v1/settings", {
				signal: AbortSignal.any([signal, AbortSignal.timeout(settingsReadTimeoutMs)]),
			});
			const { data, error } = response ?? {};
			if (error) throw error;
			return {
				defaultSessionMode: (data?.defaultSessionMode ?? "tui") as SessionMode,
				harnessDefaults: data?.harnessDefaults ?? {},
				chatHarnesses: data?.chatHarnesses ?? [],
				client: data?.client ?? "",
				// Offering gates fail closed for cloud and open for local, so a daemon
				// that predates them behaves like a plain local install.
				localEnabled: data?.localEnabled ?? true,
				cloudEnabled: data?.cloudEnabled ?? false,
				cloudControlPlaneUrl: data?.cloudControlPlaneUrl ?? "",
				trackerIntakeEnabled: data?.trackerIntakeEnabled ?? false,
				// A daemon that predates the setting never moves sessions.
				versionRefresh: data?.versionRefresh ?? false,
				// A daemon that predates the setting never adds the instruction.
				computerUse: data?.computerUse ?? false,
				// A daemon that predates the beta never adds attribution.
				commitAttribution: data?.commitAttribution ?? false,
				// Absent on a daemon that predates the setting, which hides the row.
				skillSharing: data?.skillSharing,
				// Absent on a daemon that predates retention, which keeps every session.
				sessionRetentionDays: data?.sessionRetentionDays,
				accountHandoff: data?.accountHandoff ?? false,
			};
		},
	};
}

export function useSettings(hostId?: string, enabled = true) {
	// A function default would need the query's own types; treat it as 0.
	const clientStaleTime = useQueryClient().getDefaultOptions().queries?.staleTime;
	const defaultStaleTime = typeof clientStaleTime === "function" ? 0 : clientStaleTime;
	const query = useQuery({
		...settingsQueryOptions(hostId),
		enabled,
		// The shell's shared poll updates local settings; remote hosts own an
		// individual interval because they don't participate in that poll.
		...(hostId
			? { refetchInterval: settingsRefetchInterval }
			: {
					staleTime: enabled
						? (settingsQuery: Query<Settings>) =>
							settingsQuery.isStaleByTime(defaultStaleTime) ? 0 : Infinity
						: Infinity,
				}),
	});

	return {
		settings: query.data,
		isLoading: query.isLoading,
		error: query.error ? apiErrorMessage(query.error) : undefined,
	};
}

/**
 * Drives the local settings poll from one place. Mounted once by the shell; it
 * never re-renders its host (notifyOnChangeProps: []), it only keeps the timer.
 */
export function useSettingsPolling() {
	useQuery({ ...settingsQueryOptions(), refetchInterval: settingsRefetchInterval, notifyOnChangeProps: [] });
}

export function useUpdateSessionInterface() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (mode: SessionMode) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/session-interface", {
				body: { defaultSessionMode: mode },
			});
			if (error) throw error;
			return data;
		},
		// Refetch rather than writing the value in locally: the daemon is the source
		// of truth, and the control must not claim a change it did not persist.
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (mode: SessionMode) => mutation.mutate(mode),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

/** Saves which models one harness offers without replacing other harnesses' entries. */
export function useUpdateHarnessDefault(hostId?: string) {
	const queryClient = useQueryClient();
	const key = hostId ? ["settings", hostId] : settingsQueryKey;
	const mutation = useMutation({
		mutationFn: async ({ agentId, disabledModels }: { agentId: string; disabledModels: string[] }) => {
			const { data, error } = await (hostId ? clientForHost(hostId) : apiClient).PATCH("/api/v1/settings/harness-defaults/{agent}", {
				params: { path: { agent: agentId } }, body: { disabledModels },
			});
			if (error) throw error;
			return data;
		},
		onSuccess: async (data) => {
			queryClient.setQueryData<Settings>(key, (current) => current ? { ...current, harnessDefaults: data?.harnessDefaults ?? {} } : current);
			await queryClient.invalidateQueries({ queryKey: key, exact: true });
		},
	});
	return { update: mutation.mutateAsync, error: mutation.error ? apiErrorMessage(mutation.error) : undefined };
}

export function useUpdateVersionRefresh() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (enabled: boolean) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/version-refresh", {
				body: { enabled },
			});
			if (error) throw error;
			return data;
		},
		// Refetch rather than writing the value in locally: the daemon is the source
		// of truth, and the control must not claim a change it did not persist.
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (enabled: boolean) => mutation.mutate(enabled),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

export function useUpdateSessionRetention() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (days: number) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/session-retention", {
				body: { days },
			});
			if (error) throw error;
			return data;
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (days: number) => mutation.mutate(days),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

export function useUpdateAccountHandoff() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (enabled: boolean) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/account-handoff", {
				body: { enabled },
			});
			if (error) throw error;
			return data;
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (enabled: boolean) => mutation.mutate(enabled),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

/** Switches the Orchestrator attribution beta. Applies to sessions started afterwards. */
export function useUpdateCommitAttribution() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (enabled: boolean) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/commit-attribution", {
				body: { enabled },
			});
			if (error) throw error;
			return data;
		},
		// The daemon is the source of truth: refetch instead of assuming the write.
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (enabled: boolean) => mutation.mutate(enabled),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

/** Switches sharing the user's skills with every agent. A running session follows at its next resume. */
export function useUpdateSkillSharing() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (enabled: boolean) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/skill-sharing", {
				body: { enabled },
			});
			if (error) throw error;
			return data;
		},
		// The daemon is the source of truth: refetch instead of assuming the write.
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (enabled: boolean) => mutation.mutate(enabled),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

export function useUpdateComputerUse() {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (enabled: boolean) => {
			const { data, error } = await apiClient.PATCH("/api/v1/settings/computer-use", {
				body: { enabled },
			});
			if (error) throw error;
			return data;
		},
		// The daemon is the source of truth: refetch instead of assuming the write.
		onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
	});

	return {
		update: (enabled: boolean) => mutation.mutate(enabled),
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
	};
}

export function useUpdateKanbanSettings(hostId?: string) {
	const queryClient = useQueryClient();
	const key = hostId ? ["settings", hostId] : settingsQueryKey;
	const mutation = useMutation({
		mutationFn: async (next: KanbanSettings) => {
			const normalized = normalizeKanbanSettings(next);
			const { data, error } = await (hostId ? clientForHost(hostId) : apiClient).PATCH("/api/v1/settings/kanban", {
				body: normalized,
			});
			if (error) throw error;
			return data;
		},
		onSuccess: async (data) => {
			if (data?.kanban) {
				queryClient.setQueryData<Settings>(key, (current) =>
					current ? { ...current, kanban: normalizeKanbanSettings(data.kanban) } : mapSettingsResponse(data),
				);
			}
			await queryClient.invalidateQueries({ queryKey: key, exact: true });
		},
	});

	return {
		update: mutation.mutateAsync,
		saving: mutation.isPending,
		error: mutation.error ? apiErrorMessage(mutation.error) : undefined,
		reset: mutation.reset,
	};
}
