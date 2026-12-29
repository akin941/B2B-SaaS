/** English texts, key for key those of `tr.ts`. */
import type { Catalogue } from './catalogue.ts';

export const en: Catalogue = {
  'app.name': 'AI Business OS',

  'language.label': 'Language',
  'language.tr': 'Türkçe',
  'language.en': 'English',

  'common.skipToContent': 'Skip to content',
  'common.loading': 'Loading…',
  'common.slow': 'This is taking longer than expected. Please wait.',
  'common.retry': 'Try again',
  'common.offline': 'You appear to be offline.',
  'common.signOut': 'Sign out',
  'common.signingOut': 'Signing out…',

  'signIn.title': 'Sign in',
  'signIn.intro': 'Sign in to your account to continue.',
  'signIn.email': 'Email address',
  'signIn.password': 'Password',
  'signIn.showPassword': 'Show',
  'signIn.hidePassword': 'Hide',
  'signIn.showPasswordLabel': 'Show password',
  'signIn.hidePasswordLabel': 'Hide password',
  'signIn.submit': 'Sign in',
  'signIn.submitting': 'Signing in…',
  'signIn.help': 'If you do not have an account, ask your administrator.',
  'signIn.expired': 'Your session has ended. Please sign in again.',
  'signIn.failedTitle': 'Sign-in failed',
  'signIn.failed':
    'Check your email address and password. After many attempts in a row, wait a while and try again.',
  'signIn.emailMissing': 'Enter your email address.',
  'signIn.passwordMissing': 'Enter your password.',

  'tenant.title': 'Choose a workspace',
  'tenant.memberships': {
    one: 'You are a member of {count} workspace.',
    other: 'You are a member of {count} workspaces. Choose the one to work in.',
  },
  'tenant.current': 'Current',
  'tenant.switching': 'Opening the workspace…',
  'tenant.back': 'Back to the home page',
  'tenant.signedInAs': 'You are signed in as {email}.',
  'tenant.noneTitle': 'You have no workspace',
  'tenant.none':
    'Your account does not belong to a workspace yet. Ask your administrator to add you.',
  'tenant.checkAgain': 'Check again',
  'tenant.checking': 'Checking…',
  'tenant.stillNone': 'You have not been added to a workspace yet.',

  'shell.navigation': 'Main menu',
  'shell.workspace': 'Workspace',
  'shell.switchWorkspace': 'Switch',
  'shell.switchWorkspaceLabel': 'Switch workspace',
  'shell.account': 'Account menu: {name}',

  'nav.home': 'Home',

  'home.title': 'Home',
  'home.welcome': 'Welcome, {name}.',
  'home.workspace': 'Workspace details',
  'home.name': 'Name',
  'home.slug': 'Short name',
  'home.locale': 'Default language',
  'home.note': 'This version shows only the basic details of your workspace.',

  'notFound.title': 'Page not found',
  'notFound.body': 'There is no page at this address. Check the address or go to the home page.',
  'notFound.home': 'Go to the home page',

  'unreachable.title': 'The server cannot be reached',

  'crash.title': 'Something went wrong',
  'crash.body': 'The page could not be shown. Reload the page.',
  'crash.reload': 'Reload the page',

  'config.title': 'The application could not start',
  'config.missing':
    'The configuration file (config.json) could not be read. Tell your system administrator.',
  'config.invalid':
    'The configuration file (config.json) is not valid. Tell your system administrator.',

  'error.network': 'The server could not be reached. Check your connection and try again.',
  'error.schema': 'The server sent an unexpected answer. Reload the page.',
  'error.unknown': 'An unexpected error occurred. Request number for support: {requestId}',
  'error.VALIDATION_FAILED': 'What was sent was not accepted. Check the fields.',
  'error.UNAUTHENTICATED': 'Your session has ended. Please sign in again.',
  'error.FORBIDDEN': 'You are not allowed to do this.',
  'error.NOT_FOUND': 'The record was not found.',
  'error.CONFLICT': 'This conflicts with the current state of the record. Reload the page.',
  'error.VERSION_CONFLICT': 'Someone else changed this record in the meantime. Reload the page.',
  'error.IDEMPOTENCY_MISMATCH': 'The action could not be completed. Reload the page and try again.',
  'error.RATE_LIMITED': 'Too many requests in a short time. Wait a moment and try again.',
  'error.rateLimitedFor': {
    one: 'Too many requests in a short time. Try again in {count} second.',
    other: 'Too many requests in a short time. Try again in {count} seconds.',
  },
  'error.UNAVAILABLE': 'The service is temporarily unavailable. Try again shortly.',
  'error.INTERNAL': 'Something went wrong on the server. Request number for support: {requestId}',
};
