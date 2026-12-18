import { Outlet, createFileRoute, redirect, useParams, useSearch } from "@tanstack/react-router";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { SpinboxLaunch } from "../spin/launch";
import { SpinboxDelete } from "../spin/delete";
import { SpinboxCreatePr } from "../spin/createPr";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { SpinboxForget, SpinboxOpen, SpinboxPairing } from "../spin/environments";
import { SpinboxPendingRequest } from "../spin/pendingRequest";
import { SpinboxChanges } from "../spin/changes";

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  // Spinbox: a chat of a workspace this client has not paired with pairs it, what the page asks to
  // open is opened, and a workspace it no longer lists is forgotten (spin/environments).
  const { environmentId } = useParams({ strict: false }) as { environmentId?: string };
  // Spinbox: the Inbox's side panel shows a chat's pending request alone (spin/pendingRequest), and
  // a task page's Changes tab its diff panel alone (spin/changes).
  const { view } = useSearch({ strict: false }) as { view?: unknown };
  const compact = view === "compact" && shownTarget?.kind === "server" ? shownTarget : null;
  const changes = view === "changes" && shownTarget?.kind === "server" ? shownTarget : null;
  return (
    <>
      <SpinboxLaunch />
      <SpinboxDelete />
      <SpinboxCreatePr />
      <SpinboxPairing environmentId={environmentId} />
      <SpinboxOpen />
      <SpinboxForget />
      {shownTarget?.kind === "server" && !modalOpen && compact === null && changes === null ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {compact ? (
        <SpinboxPendingRequest threadRef={compact.threadRef} />
      ) : changes ? (
        <SpinboxChanges threadRef={changes.threadRef} />
      ) : shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
