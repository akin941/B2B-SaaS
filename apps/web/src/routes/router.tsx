/** The routes, in code. What a person may see is decided in one place: redirect.ts. */
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useRouter,
  useRouterState,
  type RouterHistory,
} from '@tanstack/react-router';
import { useLayoutEffect } from 'react';
import { useStoreState } from '../ui/context.tsx';
import { HomeScreen } from '../ui/home.tsx';
import { SelectTenantScreen } from '../ui/select-tenant.tsx';
import { Shell } from '../ui/shell.tsx';
import { SignInScreen } from '../ui/sign-in.tsx';
import { Crash, NotFound, Splash, Unreachable } from '../ui/status.tsx';
import { redirectFor } from './redirect.ts';

function Root() {
  const { session } = useStoreState();
  const router = useRouter();
  // Decided on the screen that would be shown. The address moves on before the screen does: judged
  // by the address, the screen that is being left would be drawn once more.
  const match = useRouterState({ select: (state) => state.matches.at(-1) });
  const { redirect } = (match?.search ?? {}) as { redirect?: unknown };
  const target = match ? redirectFor(session, match.pathname, redirect) : undefined;

  useLayoutEffect(() => {
    if (target !== undefined) router.history.replace(target);
  }, [router, target]);

  if (session.kind === 'loading') return <Splash />;
  if (session.kind === 'unreachable') {
    return <Unreachable failure={session.failure} trying={session.trying} />;
  }
  // Not a frame of a screen that the person is about to leave.
  return target === undefined ? <Outlet /> : null;
}

const root = createRootRoute({ component: Root });
const signIn = createRoute({
  getParentRoute: () => root,
  path: '/sign-in',
  component: SignInScreen,
});
const selectTenant = createRoute({
  getParentRoute: () => root,
  path: '/select-tenant',
  component: SelectTenantScreen,
});
const shell = createRoute({ getParentRoute: () => root, id: 'shell', component: Shell });
const home = createRoute({ getParentRoute: () => shell, path: '/', component: HomeScreen });
/** Every other address: a page of the shell that says so. */
const unknown = createRoute({ getParentRoute: () => shell, path: '$', component: NotFound });

const tree = root.addChildren([signIn, selectTenant, shell.addChildren([home, unknown])]);

export const createAppRouter = (history?: RouterHistory) =>
  createRouter({
    routeTree: tree,
    defaultErrorComponent: Crash,
    ...(history ? { history } : {}),
  });

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
