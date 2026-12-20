import { type GeneratedI18nStructure, i18n } from '#i18n';
import type { AppError } from '@/lib/errors';
import { isLanguageCode } from '@/lib/languages';
import { localizedLanguageName } from '@/lib/ui-locale';

// Stable error codes → UI copy keys (src/locales, `errors.*`). Extension pages (settings,
// popup) and the background import it; content scripts must not (scripts/check-build.mjs):
// they show the `userMessage` the background attaches (src/content/error-text.ts). The copy
// is looked up per call, never at module top level (docs/plans/i18n.md 4.2).

/** The one entry with a language's name in it is looked up on its own (copyFor). */
type ErrorKey = Exclude<
  Extract<keyof GeneratedI18nStructure, `errors.${string}`>,
  'errors.provider.localNotReady'
>;

const MESSAGES: Record<string, ErrorKey> = {
  'config/newer-version': 'errors.config.newerVersion',
  'config/write-failed': 'errors.config.writeFailed',
  'config/read-failed': 'errors.config.readFailed',
  'network/extension-unreachable': 'errors.network.extensionUnreachable',
  'network/page-unreachable': 'errors.network.pageUnreachable',
  'validation/payload-too-large': 'errors.validation.payloadTooLarge',
  'validation/empty-translation': 'errors.validation.emptyTranslation',
  'validation/invalid-payload': 'errors.validation.invalidPayload',
  'validation/forbidden-sender': 'errors.validation.forbiddenSender',
  'validation/invalid-secret': 'errors.validation.invalidSecret',
  'config/invalid-base-url': 'errors.config.invalidBaseUrl',
  'config/model-required': 'errors.config.modelRequired',
  'config/permission-missing': 'errors.config.permissionMissing',
  'config/provider-limit': 'errors.config.providerLimit',
  'config/provider-missing': 'errors.config.providerMissing',
  'config/style-limit': 'errors.config.styleLimit',
  'config/style-missing': 'errors.config.styleMissing',
  'config/invalid-value': 'errors.config.invalidValue',
  'config/invalid-extra-body': 'errors.config.invalidExtraBody',
  'config/glossary-limit': 'errors.config.glossaryLimit',
  'config/glossary-duplicate': 'errors.config.glossaryDuplicate',
  'config/glossary-missing': 'errors.config.glossaryMissing',
  'config/glossary-invalid': 'errors.config.invalidValue',
  'config/glossary-newer-version': 'errors.config.glossaryNewerVersion',
  'config/glossary-write-failed': 'errors.config.writeFailed',
  'config/polish-needs-ai': 'errors.config.polishNeedsAi',
  'provider/unauthorized': 'errors.provider.unauthorized',
  'provider/local-origin-rejected': 'errors.provider.localOriginRejected',
  // With the language's name when the error carries one (copyFor).
  'provider/local-not-ready': 'errors.provider.localNotReadyPair',
  'provider/local-unsupported-source': 'errors.provider.localUnsupportedSource',
  'provider/local-unavailable': 'errors.provider.localUnavailable',
  'provider/not-found': 'errors.provider.notFound',
  'provider/quota-exceeded': 'errors.provider.quotaExceeded',
  'provider/server-error': 'errors.provider.serverError',
  'provider/output-truncated': 'errors.provider.outputTruncated',
  'provider/content-blocked': 'errors.provider.contentBlocked',
  'rate-limit/too-many-requests': 'errors.rateLimit.tooManyRequests',
  'rate-limit/port-busy': 'errors.rateLimit.portBusy',
  'network/fetch-failed': 'errors.network.fetchFailed',
  'network/timeout': 'errors.network.timeout',
  'network/stream-interrupted': 'errors.network.streamInterrupted',
  'provider/bad-request': 'errors.provider.badRequest',
  'validation/bad-response': 'errors.validation.badResponse',
  'validation/unsupported-page': 'errors.validation.unsupportedPage',
};

function copyFor({ code, language }: AppError): string | undefined {
  if (code === 'provider/local-not-ready' && isLanguageCode(language)) {
    return i18n.t('errors.provider.localNotReady', [localizedLanguageName(language)]);
  }
  const key = MESSAGES[code];
  return key === undefined ? undefined : i18n.t(key);
}

export function describeError(error: AppError, fallback = i18n.t('errors.generic')): string {
  return copyFor(error) ?? fallback;
}

/**
 * Attaches this table's copy as `userMessage` when the code is in it; unknown codes are
 * returned untouched (the content side picks its own fallback). Background only.
 */
export function withUserMessage(error: AppError): AppError {
  const userMessage = copyFor(error);
  return userMessage === undefined ? error : { ...error, userMessage };
}
