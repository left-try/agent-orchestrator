import { OrchestratorStartingChat } from "./chat/OrchestratorStartingChat";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
	SessionsBoardGridView,
	chipTone,
	largestSession,
	type ChipTone,
} from "@aoagents/product-ui";
import { AlertTriangle, Archive, Plus, RotateCw, SlidersHorizontal } from "@/components/app-icons";
import {
	CLOUD_PROJECT_KIND,
	isScratchpadWorkspace,
	STANDALONE_WORKSPACE_ID,
	type WorkspaceSession,
	isOrchestratorSession,
	newestActiveOrchestrator,
	orchestratorHealth,
	workerSessions,
	hasConfiguredOrchestratorAgent,
} from "../types/workspace";
import { isArchivedSession } from "../lib/standalone-archive";
import { boardSearchTokens, filterBoardSessions } from "../lib/board-search";
import {
	getKanbanColumnView,
	type KanbanColumnView,
} from "../lib/session-presentation";
import { useSessionMenuAvailable } from "../hooks/useAppMenuCommand";
import { isSettingsPageOpen, useAppShortcut, useSessionShortcut } from "../hooks/useAppShortcut";
import { useTerminateSession } from "../hooks/useTerminateSession";
import { useCloudCp } from "../hooks/useCloudCp";
import { useSessionParticipants } from "../hooks/useSessionParticipants";
import { useCloudProjectsQuery, useRemoteProjectQuery, useWorkspaceQuery, workspaceQueryKeyForHost } from "../hooks/useWorkspaceQuery";
import { useCloudOffering } from "../hooks/useCloudOffering";
import { FREESTYLE_PROVIDER, projectSandboxProvider, SHARE_FEATURE } from "../lib/cloud-offering";
import { defaultKanbanSettings, useSettings } from "../hooks/useSettings";
import { useBacklogItems, type BacklogItem } from "../hooks/useBacklog";
import { BoardWelcome, ProjectBoardEmpty } from "./BoardEmptyStates";
import { ProjectImportOffer } from "./ProjectImportOffer";
import { HostOfflineStatus, hostOfflineReasonKey } from "./HostOfflineStatus";
import { KanbanCustomizeDialog } from "./KanbanCustomizeDialog";
import { AddBacklogItemDialog, BacklogItemDetailDialog } from "./BacklogDialogs";
import { PageTopbar, PageTopbarTitle } from "./PageTopbar";
import { useTeamsEnabled } from "../hooks/useTeamsEnabled";
import { ShareSessionDialog } from "./ShareSessionDialog";
import { ToolbarSearch } from "./PageToolbar";
import { formatTimeCompact } from "../lib/format-time";
import { restartProjectOrchestrator } from "../lib/restart-orchestrator";
import { usesPreviewWorkspaceData } from "../lib/preview-mode";
import { demoBoardSessions } from "../lib/demo-board-sessions";
import { useUiStore } from "../stores/ui-store";
import { DaemonStartupLoader } from "./DaemonStartupLoader";
import { useBoardPresentation } from "../hooks/useBoardPresentation";
import { useProjectOrchestratorAction } from "../hooks/useProjectOrchestratorAction";
import { openRemoteOrchestrator } from "../lib/remote-orchestrator";
import { labelForHost } from "../lib/host-clients";
import { cn } from "../lib/utils";
import { useConnectedHosts } from "../hooks/useHostConnection";
import { LOCAL_HOST, refKey, sessionUiKey } from "../lib/hosts";
import { useShellMaybe } from "../lib/shell-context";
import { sessionNavigateTarget } from "../lib/navigate-to-session";
import { ProjectTerminationFeedback } from "./SessionTopbarActions";
import { ProjectBoardActions } from "./ProjectBoardActions";
import { useDiagnosticsEnabled, usePressureState, useSessionMemory } from "../hooks/useSessionMemory";
import { AppMemoryIndicator, toSessionFacts } from "./SessionMemoryPanel";
import { Button } from "./ui/button";
import { sessionMatchesWorkspaceFolder } from "../lib/workspace-folder";
import { recordManualWorkerOpen } from "../lib/session-management-telemetry";
import {
	BoardSessionCardAdapter,
	sessionsBoardLabels,
} from "./SessionsBoardAdapters";

/** Focus here keeps Cmd/Ctrl+F for itself (its own find, or plain text editing). */
const BOARD_FIND_YIELDS_TO = "[role='dialog'], input, textarea, [contenteditable='true'], [role='textbox'], .xterm, .terminal-surface, .monaco-editor, .cm-editor, iframe, webview, [data-chat-find-scope], [data-chat-find-surface]";

type SessionsBoardProps = {
	/** When set, the board shows only this project's sessions. */
	projectId?: string;
	hostId?: string;
	/** When set, narrows the workspace board to one child folder's Kanban + orchestrator. */
	folder?: string;
};

export function SessionsBoard({ projectId, hostId, folder }: SessionsBoardProps) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const shell = useShellMaybe();
	const connected = useConnectedHosts().includes(hostId ?? "");
	const hostOffline = Boolean(hostId) && !connected;
	const savedHost = hostId ? shell?.remoteHosts?.find((host) => host.hostId === hostId) : undefined;
	const hostLabel = hostId ? labelForHost(hostId) ?? savedHost?.label ?? hostId : undefined;
	const activeFolder = folder?.trim() || undefined;
	const scopeKey = `${refKey({ host: hostId ?? LOCAL_HOST, id: projectId ?? "all" })}:${encodeURIComponent(activeFolder ?? "")}`;
	const { settings } = useSettings(hostId, !hostId);
	const kanbanSettings = settings?.kanban ?? defaultKanbanSettings();
	const columns: KanbanColumnView[] = useMemo(() => {
		return kanbanSettings.columns
			.filter((pref) => pref.enabled)
			.map((pref) => {
				const base = getKanbanColumnView(pref.id, t);
				const customLabel = pref.label?.trim();
				return customLabel ? { ...base, label: customLabel } : base;
			});
	}, [kanbanSettings.columns, t]);
	const backlogEnabled = !hostId && kanbanSettings.columns.some((col) => col.id === "backlog" && col.enabled);
	const localWorkspaceQuery = useWorkspaceQuery();
	const remoteProjectQuery = useRemoteProjectQuery(hostId ?? "", projectId ?? "");
	const all = localWorkspaceQuery.data ?? [];
	const workspaces = hostId
		? remoteProjectQuery.data ? [remoteProjectQuery.data] : []
		: projectId ? all.filter((candidate) => candidate.id === projectId) : all;
	const workspace = projectId ? workspaces[0] : undefined;
	const folderRepos = workspace?.workspaceRepos ?? [];
	const folderRepo = activeFolder
		? folderRepos.find((repo) => repo.relativePath === activeFolder || repo.name === activeFolder)
		: undefined;
	const backlogItems = useBacklogItems(projectId, backlogEnabled && workspaces.length > 0).items;
	const projectNamesById = useMemo(
		() => new Map(workspaces.map((candidate) => [candidate.id, candidate.name])),
		[workspaces],
	);
	const [customizeOpen, setCustomizeOpen] = useState(false);
	const [addBacklogOpen, setAddBacklogOpen] = useState(false);
	const [selectedBacklogItem, setSelectedBacklogItem] = useState<BacklogItem | null>(null);
	const [backlogDetailOpen, setBacklogDetailOpen] = useState(false);
	// A Freestyle cloud project's orchestrator starts in place (see
	// OrchestratorStartingChat); its session does not exist yet, so the
	// project's provider decides, as the control plane's does.
	// Only this machine's cloud projects start in place: a remote host's board
	// never reads this machine's cloud settings (as useCloudCp below).
	const localCloudBoard = !hostId && workspace?.kind === CLOUD_PROJECT_KIND;
	const cloudProjects = useCloudProjectsQuery({ enabled: localCloudBoard });
	const offering = useCloudOffering(localCloudBoard);
	const cloudProject = cloudProjects.data?.find((candidate) => candidate.id === projectId);
	const startsInPlace = localCloudBoard && cloudProject !== undefined &&
		projectSandboxProvider(cloudProject.config, offering) === FREESTYLE_PROVIDER;
	// Board chrome stays route-oriented; project context remains in the sidebar.
	const boardLabel = t("shell.board");
	const folderLabel = folderRepo?.name ?? activeFolder;
	const liveSessions = workspaces
		.flatMap((candidate) => workerSessions(candidate.sessions))
		.filter((session) => !session.needsResume || isArchivedSession(session))
		.filter((session) => !activeFolder || sessionMatchesWorkspaceFolder(session, activeFolder, folderRepos));
	const demoWorkspaceId = projectId ?? workspaces[0]?.id;
	const sessions = !hostId && usesPreviewWorkspaceData && demoWorkspaceId && liveSessions.length === 0 && !activeFolder
		? demoBoardSessions(demoWorkspaceId)
		: liveSessions;
	const orchestrator = projectId
		? newestActiveOrchestrator(workspaces[0]?.sessions ?? [], activeFolder ?? "")
		: undefined;
	const projectActions = useProjectOrchestratorAction({
		projectId,
		project: workspace,
		orchestrator,
		folder: activeFolder,
		source: "board",
		hostId,
	});
	const { isProjectRestarting, isProvisioning } = projectActions;
	// A Freestyle cloud project just created starts its orchestrator on its own
	// (only those are flagged, see CreateProjectFlow), so it opens on the
	// orchestrator starting in place rather than on an empty board.
	const autoStartFlagged = useUiStore((state) => !hostId && projectId !== undefined && state.autoStartOrchestratorProjectIds.has(projectId));
	const autoStartPending = autoStartFlagged && !orchestrator;
	const { openOrchestrator } = projectActions;
	useEffect(() => {
		if (!autoStartFlagged || !projectId) return;
		if (orchestrator) {
			useUiStore.getState().setAutoStartOrchestrator(projectId, false);
			return;
		}
		if (workspace?.kind !== CLOUD_PROJECT_KIND || !startsInPlace) return;
		// Read the store, not this render: the flag is consumed exactly once.
		const ui = useUiStore.getState();
		if (!ui.autoStartOrchestratorProjectIds.has(projectId)) return;
		ui.setAutoStartOrchestrator(projectId, false);
		openOrchestrator();
	}, [autoStartFlagged, openOrchestrator, orchestrator, projectId, startsInPlace, workspace?.kind]);
	// A Cloud standalone agent has no board: its one session is the agent.
	// Arriving on its project (archiving it from Pinned) leaves for Home.
	useEffect(() => {
		if (workspace?.standaloneAgent) void navigate({ to: "/", replace: true });
	}, [navigate, workspace?.standaloneAgent]);
	useSessionShortcut("open-orchestrator", () => {
		if (!projectId || projectId === STANDALONE_WORKSPACE_ID || isScratchpadWorkspace(workspace) || workspace?.shared) return;
		projectActions.openOrchestrator();
	}, Boolean(projectId) && !projectActions.isSpawning && !isProvisioning);
	useSessionMenuAvailable(
		"open-orchestrator",
		Boolean(projectId) && projectId !== STANDALONE_WORKSPACE_ID && !isScratchpadWorkspace(workspace) && !workspace?.shared && !projectActions.isSpawning && !isProvisioning,
	);
	const setProjectRestarting = useUiStore((state) => state.setProjectRestarting);
	const setOrchestratorReplacementError = useUiStore((state) => state.setOrchestratorReplacementError);
	const setOrchestratorStartupError = useUiStore((state) => state.setOrchestratorStartupError);
	const health = workspace ? orchestratorHealth(workspace, isProjectRestarting, activeFolder ?? "") : { state: "ok" as const };
	// Someone this project was shared with works through what was shared and
	// the owner's orchestrator: they can't start tasks or an orchestrator
	// here, so the board offers neither and doesn't ask them to.
	const guest = Boolean(workspace?.shared);
	// The archive itself is the shell's modal; the board only shows its count.
	const archivedCount = sessions.filter(isArchivedSession).length;
	const activeSessions = sessions.filter((candidate) => !isArchivedSession(candidate));
	// Who is in each shared cloud session, read without joining any of them.
	const participantsBySession = useSessionParticipants(activeSessions, !hostId);
	const cloudBoard = !hostId && activeSessions.some((session) => Boolean(session.cloud));
	const { userId: cloudUserId } = useCloudCp(cloudBoard);
	// Share on a card, as the session header has it: only the session's own
	// organization shares it, once WorkOS enables sharing for that organization,
	// and a standalone agent shared with this person stays its owner's to share.
	const shareOffering = useCloudOffering(cloudBoard);
	const teams = useTeamsEnabled();
	const sharingEnabled = cloudBoard && shareOffering.features?.includes(SHARE_FEATURE) === true;
	const canShareSession = (session: WorkspaceSession): boolean => {
		if (!sharingEnabled || !session.cloud || session.isTerminated === true || isOrchestratorSession(session)) return false;
		if (session.cloud.orgId !== shareOffering.org?.id) return false;
		const owner = workspaces.find((candidate) => candidate.id === session.workspaceId);
		return !(owner?.standaloneAgent && owner.shared);
	};
	// The card the share dialog is for, kept while it closes so its content stays put.
	const [shareTarget, setShareTarget] = useState<WorkspaceSession | null>(null);
	const [shareOpen, setShareOpen] = useState(false);
	const shareTargetWorkspace = shareTarget ? workspaces.find((candidate) => candidate.id === shareTarget.workspaceId) : undefined;
	const boardSessions = activeSessions.map((session) =>
		session.status === "no_signal" || session.displayStatus === "No signal"
			? { ...session, kanbanColumn: "building" as const }
			: session,
	).map((session) => {
		if (!kanbanSettings.moveMergedToDone && session.kanbanColumn === "done") {
			return { ...session, kanbanColumn: "ready" as const };
		}
		return session;
	});
	// Search narrows the cards already loaded for this board; lanes and their
	// order are the grid's, so a match stays where it was. Each board scope
	// starts unfiltered (the local project route keeps this component mounted).
	const [searchQuery, setSearchQuery] = useState("");
	const [searchScope, setSearchScope] = useState(scopeKey);
	if (searchScope !== scopeKey) {
		setSearchScope(scopeKey);
		setSearchQuery("");
	}
	// Typing narrows on a deferred render; clearing (or a new scope) restores
	// the whole board at once instead of one render with the old query.
	const deferredQuery = useDeferredValue(searchQuery);
	const deferredSearchQuery = searchQuery === "" ? "" : deferredQuery;
	const boardRef = useRef<HTMLDivElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const searching = boardSearchTokens(deferredSearchQuery).length > 0;
	const visibleBoardSessions = filterBoardSessions(boardSessions, deferredSearchQuery);
	const searchMissed = searching && boardSessions.length > 0 && visibleBoardSessions.length === 0;
	const clearSearch = () => {
		setSearchQuery("");
		// The button that cleared it goes away with the empty state.
		requestAnimationFrame(() => searchInputRef.current?.focus());
	};
	// Cmd/Ctrl+F is find-in-chat's chord, claimed by whichever surface is in
	// front. The board takes it while its field is on screen, unless a dialog,
	// terminal, editor or another field has focus, or a chat on screen owns it.
	const canFocusSearch = useCallback(() => {
		const input = searchInputRef.current;
		if (!input || input.getClientRects().length === 0 || isSettingsPageOpen() || useUiStore.getState().archiveModal) return false;
		const focused = document.activeElement;
		if (focused === input) return true;
		if (focused instanceof Element && focused !== document.body) {
			if (focused.closest(BOARD_FIND_YIELDS_TO)) return false;
			if (boardRef.current?.contains(focused)) return true;
		}
		return !Array.from(document.querySelectorAll("[data-chat-find-surface]")).some((surface) => surface.getClientRects().length > 0);
	}, []);
	useAppShortcut("find-in-chat", () => {
		searchInputRef.current?.focus();
		searchInputRef.current?.select();
	}, true, canFocusSearch);
	const boardLabels = sessionsBoardLabels(t);
	const presentation = useBoardPresentation({
		projectId,
		isSuccess: localWorkspaceQuery.isSuccess,
		isError: localWorkspaceQuery.isError,
		hasProjects: workspaces.length > 0,
		hasWorkerSessions: liveSessions.length > 0,
		hasBacklogContent: backlogEnabled,
	});
	const showStartup = !hostId && presentation.showStartup;
	const showWelcome = !hostId && presentation.showWelcome;
	const showProjectEmpty = hostId
		? connected && remoteProjectQuery.isSuccess && Boolean(workspace) && liveSessions.length === 0
		: presentation.showProjectEmpty;
	// Memory and CPU monitoring is a developer tool: the light, the card chips
	// and the window behind them only exist with Diagnostics on in Developer mode.
	// They read this machine, so another machine's board shows none of them.
	const diagnostics = useDiagnosticsEnabled();
	// The light leads the board's actions, before the Task button, not in the archive bar.
	const memoryLight = diagnostics && !hostId ? <AppMemoryIndicator /> : null;
	const customizeButton = !hostId && workspaces.length > 0 ? (
		<Button
			aria-label={t("kanban.customize")}
			data-testid="board-customize-button"
			onClick={() => setCustomizeOpen(true)}
			size="sm"
			type="button"
			variant="quiet"
		>
			<SlidersHorizontal className="size-icon-md" aria-hidden="true" />
			<span data-compact-label="">{t("kanban.customize")}</span>
		</Button>
	) : null;
	// Per-session readings feed each card's resource chip. Chips are grey
	// unless the machine is tight and the card is part of the fix (idle, or
	// the single largest).
	const sessionMemory = useSessionMemory(projectId, !hostId).data;
	const memoryBySession = diagnostics ? sessionMemory : undefined;
	const pressure = usePressureState(!hostId);
	const chipToneOf = useMemo(() => {
		const now = Date.now();
		const facts = sessions
			.filter((session) => session.isTerminated !== true && !isOrchestratorSession(session))
			.map((session) => toSessionFacts(session, memoryBySession?.get(session.id), now));
		const largest = largestSession(facts);
		return (session: WorkspaceSession): ChipTone =>
			chipTone(pressure ?? "fine", facts.find((f) => f.id === session.id) ?? toSessionFacts(session, memoryBySession?.get(session.id), now), largest);
	}, [sessions, memoryBySession, pressure]);
	const hasArchive = archivedCount > 0;
	const terminateSession = useTerminateSession();
	const activeScopeRef = useRef(scopeKey);
	activeScopeRef.current = scopeKey;
	const openSession = useCallback((session: WorkspaceSession) => {
		if (session.kind === "worker") recordManualWorkerOpen(session.id, hostId);
		void navigate(sessionNavigateTarget(session.workspaceId, session.id, hostId));
	}, [navigate, hostId]);
	const openSessionArtifact = useCallback((session: WorkspaceSession, path: string) => {
		useUiStore.getState().requestWorkspaceFileOpen(session.id, path, hostId, "artifact");
		openSession(session);
	}, [openSession, hostId]);
	const openSessionArtifacts = useCallback((session: WorkspaceSession) => {
		const uiKey = sessionUiKey(session.id, hostId);
		useUiStore.getState().initializeInspectorSession(uiKey, Boolean(session.previewUrl), true);
		useUiStore.getState().setInspectorView(uiKey, "artifacts");
		useUiStore.getState().setInspectorOpen(uiKey, true);
		openSession(session);
	}, [openSession, hostId]);

	const restartOrchestrator = async () => {
		if (!projectId || isProjectRestarting || isProvisioning) return;
		if (hostId) {
			if (!connected) return;
			setProjectRestarting(projectId, true, hostId);
			setOrchestratorStartupError(projectId, null, hostId);
			try {
				const sessionId = await openRemoteOrchestrator(hostId, projectId, orchestrator, undefined, true, "restart", activeFolder);
				await queryClient.invalidateQueries({ queryKey: workspaceQueryKeyForHost(hostId) });
				if (activeScopeRef.current === scopeKey) void navigate(sessionNavigateTarget(projectId, sessionId, hostId));
			} catch (error) {
				setOrchestratorStartupError(projectId, error instanceof Error ? error.message : t("shell.couldNotSpawn"), hostId);
			} finally {
				setProjectRestarting(projectId, false, hostId);
			}
			return;
		}
		await restartProjectOrchestrator({
			projectId,
			queryClient,
			navigate,
			setProjectRestarting,
			setOrchestratorReplacementError,
			workspaceFolder: activeFolder,
		});
	};

	const search = <ToolbarSearch persistent inputRef={searchInputRef} label={t("board.search")} query={searchQuery} onQueryChange={setSearchQuery} />;
	const actions = projectId && (!hostId || connected) ? (
		<>
			<ProjectTerminationFeedback projectId={projectId} hostId={hostId} />
			{memoryLight}
			{customizeButton}
			{search}
			{guest ? null : <ProjectBoardActions actions={projectActions} placement="header" quiet={showProjectEmpty} cloud={workspace?.kind === CLOUD_PROJECT_KIND} />}
		</>
	) : hostOffline ? (
		<>
			{search}
			<HostOfflineStatus host={savedHost} label={hostLabel ?? ""} updatedAt={workspace ? remoteProjectQuery.dataUpdatedAt : undefined} />
		</>
	) : (
		<>
			{memoryLight}
			{customizeButton}
			{search}
		</>
	);

	if (projectId && (isProvisioning || projectActions.isSpawning || autoStartPending)) {
		return <OrchestratorStartingChat
			cloud={workspace?.kind === CLOUD_PROJECT_KIND || autoStartPending}
			freestyle={startsInPlace || autoStartPending}
			coderWorkspaceUrl={orchestrator?.cloud?.coderWorkspaceUrl}
			harness={workspace?.orchestratorAgent ?? orchestrator?.provider}
		/>;
	}

	return (
		<div className="relative flex h-full min-h-0 flex-col bg-background text-foreground" data-testid="board" ref={boardRef} data-host-id={hostId} data-project-id={projectId}>
			<PageTopbar
				lead={showWelcome ? undefined : (
					<PageTopbarTitle
						data-testid="board-topbar-label"
					>
						{boardLabel}
						{folderLabel ? <span className="truncate text-muted-foreground">· {folderLabel}</span> : null}
						{hostLabel ? <span className="truncate text-muted-foreground">· {hostLabel}</span> : null}
					</PageTopbarTitle>
				)}
				actions={showWelcome ? undefined : actions}
			/>
			{connected && remoteProjectQuery.isError ? <p role="alert" className="px-4 py-3 text-sm text-destructive">{t("shell.couldNotLoadProjects")}</p> : null}
			{hostId && remoteProjectQuery.isSuccess && !workspace ? <p role="alert" className="px-4 py-3 text-sm text-destructive">{t("session.notFound")}</p> : null}
			{hostId && projectId && connected && workspace && !orchestrator && !hasConfiguredOrchestratorAgent(workspace) ? (
				<div className="mx-3 my-3 flex items-center gap-3 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
					<span className="min-w-0 flex-1">{t("remote.configureOrchestratorFirst", { label: labelForHost(hostId) ?? hostId, defaultValue: "Choose an orchestrator agent on {{label}} to start one." })}</span>
					<Button type="button" variant="ghost" size="xs" className="font-medium" onClick={() => shell?.openRemoteProjectSettings(hostId, projectId)}>{t("restoreUnavailable.configureOrchestrator")}</Button>
				</div>
			) : null}

			<div className={cn("min-h-0 flex-1 overflow-hidden", hostOffline && workspace && "opacity-75")} data-host-offline={hostOffline && workspace ? "" : undefined}>
				{projectId && !guest && health.state !== "ok" && (!hostId || connected && (health.state !== "missing" || hasConfiguredOrchestratorAgent(workspace))) ? (
					<div className="mx-3 my-3 flex items-center gap-3 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
						<AlertTriangle className="size-icon-base shrink-0 text-warning" aria-hidden="true" />
						<span className="min-w-0 flex-1">{health.message}</span>
						{health.state === "restart_needed" || health.state === "duplicates" ? (
							<Button type="button" size="sm" disabled={isProjectRestarting} onClick={() => void restartOrchestrator()} variant="primary">
								<RotateCw className="size-3.5" aria-hidden="true" />
								{t("shell.restart")}
							</Button>
						) : null}
					</div>
				) : null}
			{workspace?.folderMissing ? (
				<div className="mx-3 my-3 flex items-center gap-3 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
					<AlertTriangle className="size-icon-base shrink-0 text-warning" aria-hidden="true" />
					<span className="min-w-0 flex-1">{t("home.folderMissing")}</span>
				</div>
			) : null}
			{projectId && isProvisioning ? (
				<div
					className="mx-3 my-3 flex items-center gap-3 rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground"
					role="status"
				>
					<span
						className="size-icon-base shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent"
						aria-hidden="true"
					/>
					<span className="min-w-0 flex-1">
						{t("shell.provisioning", { defaultValue: "Setting up the project — starting the orchestrator…" })}
					</span>
				</div>
			) : null}
				{!hostId && (presentation.workspaceStartupState === "error" || localWorkspaceQuery.isError) ? (
					<p className="py-10 text-center text-xs text-passive">{t("shell.couldNotLoadSessions")}</p>
				) : hostOffline && !workspace ? (
					<div className="flex h-full min-h-0 items-center justify-center overflow-y-auto" data-testid="board-host-offline-empty">
						<div className="flex w-full max-w-xl flex-col items-center px-4 pb-empty-offset-y text-center">
							<h2 className="text-subtitle font-semibold tracking-tight text-foreground">{hostLabel}</h2>
							<p className="mt-2 text-md-sm leading-relaxed text-muted-foreground">{t(hostOfflineReasonKey(savedHost))}</p>
						</div>
					</div>
				) : hostId && !workspace ? null : showWelcome ? (
				<BoardWelcome />
				) : showProjectEmpty ? (
					<ProjectBoardEmpty
						actions={guest ? null : <ProjectBoardActions actions={projectActions} placement="empty" />}
						offer={projectId && !hostId && !activeFolder ? <ProjectImportOffer className="mt-8 w-full text-left" projectId={projectId} /> : null}
					/>
				) : columns.length === 0 ? (
					<div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-4 text-center">
						<p className="text-sm text-muted-foreground">{t("kanban.emptyAllColumns")}</p>
						{!hostId ? (
							<Button onClick={() => setCustomizeOpen(true)} size="sm" type="button" variant="secondary">
								{t("kanban.customize")}
							</Button>
						) : null}
					</div>
				) : searchMissed ? (
					<div className="flex h-full min-h-0 flex-col items-center justify-center gap-1 px-4 pb-empty-offset-y text-center" data-testid="board-search-empty">
						<p className="text-control font-medium text-foreground" role="status">
							{t("board.searchNoMatches", { query: deferredSearchQuery.trim() })}
						</p>
						<Button type="button" variant="quiet" size="sm" onClick={clearSearch}>
							{t("board.searchClear")}
						</Button>
					</div>
				) : (
					<SessionsBoardGridView
						columns={columns}
						columnCountOverride={(col) => (col === "backlog" ? backlogItems.length : undefined)}
						columnHeaderAction={(col) =>
							col.column === "backlog" && !guest && !hostId ? (
								<Button
									aria-label={t("backlog.addAria")}
									className="h-6 gap-1 px-1.5 text-2xs"
									data-testid="backlog-add-button"
									onClick={() => setAddBacklogOpen(true)}
									size="none"
									type="button"
									variant="quiet"
								>
									<Plus className="size-3" aria-hidden="true" />
									{t("backlog.add")}
								</Button>
							) : null
						}
						key={scopeKey}
						labels={boardLabels}
						renderColumnContent={(col) => {
							if (col.column !== "backlog") return undefined;
							if (backlogItems.length === 0) {
								return (
									<div
										className="rounded-lg border border-dashed border-border px-3 py-4 text-xs leading-relaxed text-muted-foreground"
										data-testid="backlog-empty-hint"
									>
										{t("backlog.emptyColumn")}
									</div>
								);
							}
							return backlogItems.map((item) => (
								<button
									key={item.id}
									className="group flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-left transition-[background-color,box-shadow] duration-[120ms] ease-out hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
									data-backlog-id={item.id}
									data-testid="backlog-item-card"
									onClick={() => {
										setSelectedBacklogItem(item);
										setBacklogDetailOpen(true);
									}}
									type="button"
								>
									<div className="flex items-start justify-between gap-2">
										<span className="line-clamp-2 text-sm-md font-semibold leading-tight tracking-tight text-foreground">
											{item.title}
										</span>
										<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
											{item.status === "implemented" ? t("backlog.statusImplemented") : t("backlog.statusOpen")}
										</span>
									</div>
									{item.summary ? (
										<p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
											{item.summary}
										</p>
									) : null}
									<div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground/80">
										<span className="truncate">
											{!projectId ? (projectNamesById.get(item.projectId) ?? item.projectId) : ""}
										</span>
										<span className="tabular-nums">{formatTimeCompact(item.updatedAt)}</span>
									</div>
								</button>
							));
						}}
						renderSessionCard={(session) => (
							<BoardSessionCardAdapter
								participants={participantsBySession.get(session.id)}
								me={cloudUserId}
								memory={memoryBySession?.get(session.id)}
								memoryTone={chipToneOf(session)}
								onOpen={() => openSession(session)}
								onOpenArtifact={(path) => openSessionArtifact(session, path)}
								onOpenArtifacts={() => openSessionArtifacts(session)}
								onTerminate={!hostId || connected ? ({ deleteArtifacts }) => terminateSession.mutate({ ...session, deleteArtifacts }) : undefined}
								onShare={canShareSession(session) ? () => {
									setShareTarget(session);
									setShareOpen(true);
								} : undefined}
								session={session}
							/>
						)}
						sessions={visibleBoardSessions}
					/>
				)}
			</div>

			{hasArchive ? (
				// Even 4px gap to the divider and the panel's bottom and left edges; the
				// 30px button puts its text on the same line as the sidebar's Sign in.
				<div className="flex shrink-0 items-center border-t border-border p-1">
					<Button
						aria-haspopup="dialog"
						aria-label={t("shell.archivedSessionsAria", { count: archivedCount })}
						data-testid="board-archive-button"
						// The shell's archive modal, the same one the sidebar and Cmd+K open.
						onClick={(event) => useUiStore.getState().openArchive({ projectId, hostId, returnFocus: event.currentTarget })}
						// The xs button at 30px (no Button size is 30).
						className="h-7.5 gap-1 px-2 text-xs"
						size="none"
						type="button"
						variant="quiet"
					>
						<Archive className="size-icon-sm" aria-hidden="true" />
						{t("shell.archivedSessions")}
						<span className="tabular-nums text-passive">{archivedCount}</span>
					</Button>
				</div>
			) : null}
			{showStartup ? <DaemonStartupLoader /> : null}
			{!hostId ? (
				<KanbanCustomizeDialog
					hostId={hostId}
					onOpenChange={setCustomizeOpen}
					open={customizeOpen}
					settings={kanbanSettings}
				/>
			) : null}
			{!hostId ? (
				<AddBacklogItemDialog
					defaultProjectId={projectId}
					onOpenChange={setAddBacklogOpen}
					open={addBacklogOpen}
					orchestratorSessionId={orchestrator?.id}
					projects={workspaces.map((candidate) => ({ id: candidate.id, name: candidate.name }))}
				/>
			) : null}
			{!hostId ? (
				<BacklogItemDetailDialog
					canImplement={!guest}
					item={selectedBacklogItem}
					onOpenChange={setBacklogDetailOpen}
					onOpenSession={(targetProjectId, sessionId) => {
						void navigate(sessionNavigateTarget(targetProjectId, sessionId, hostId));
					}}
					open={backlogDetailOpen}
					projectName={selectedBacklogItem ? projectNamesById.get(selectedBacklogItem.projectId) : undefined}
				/>
			) : null}
			{shareTarget?.cloud ? (
				<ShareSessionDialog
					open={shareOpen}
					onOpenChange={setShareOpen}
					orgId={shareTarget.cloud.orgId}
					projectId={shareTarget.workspaceId}
					sessionId={shareTarget.id}
					sessionName={shareTarget.title}
					projectName={shareTargetWorkspace?.name}
					people={teams}
					standaloneAgent={shareTargetWorkspace?.standaloneAgent}
				/>
			) : null}
		</div>
	);
}
