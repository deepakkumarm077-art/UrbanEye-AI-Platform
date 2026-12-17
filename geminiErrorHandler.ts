import crypto from 'node:crypto';

export type SupportedAssistantLanguage = 'en' | 'hi' | 'te';

export const FRIENDLY_QUOTA_MESSAGES: Record<SupportedAssistantLanguage, string> = {
  en: 'The AI Assistant is temporarily unavailable due to high usage. Please try again later. You can still submit and track civic complaints through UrbanEye AI.',
  hi: 'अधिक उपयोग के कारण AI सहायक अस्थायी रूप से अनुपलब्ध है। कृपया कुछ समय बाद पुनः प्रयास करें। आप अभी भी UrbanEye AI के माध्यम से नागरिक शिकायतें दर्ज और ट्रैक कर सकते हैं।',
  te: 'అధిక వినియోగం కారణంగా AI సహాయకుడు తాత్కాలికంగా అందుబాటులో లేడు. దయచేసి కొంత సమయం తర్వాత మళ్లీ ప్రయత్నించండి. మీరు ఇప్పటికీ UrbanEye AI ద్వారా పౌర ఫిర్యాదులను నమోదు చేసి ట్రాక్ చేయవచ్చు.',
};

export const FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES: Record<SupportedAssistantLanguage, string> = {
  en: 'The AI Assistant is temporarily unavailable. Please try again later. You can still submit and track civic complaints through UrbanEye AI.',
  hi: 'AI सहायक अस्थायी रूप से अनुपलब्ध है। कृपया कुछ समय बाद पुनः प्रयास करें। आप अभी भी UrbanEye AI के माध्यम से नागरिक शिकायतें दर्ज और ट्रैक कर सकते हैं।',
  te: 'AI సహాయకుడు తాత్కాలికంగా అందుబాటులో లేడు. దయచేసి కొంత సమయం తర్వాత మళ్లీ ప్రయత్నించండి. మీరు ఇప్పటికీ UrbanEye AI ద్వారా పౌర ఫిర్యాదులను నమోదు చేసి ట్రాక్ చేయవచ్చు.',
};

export type GeminiFailureCategory =
  | 'QUOTA_EXHAUSTED'
  | 'AUTH_OR_PERMISSION_ERROR'
  | 'INVALID_REQUEST'
  | 'TRANSIENT_MODEL_OVERLOAD_503'
  | 'UPSTREAM_ERROR';

export interface GeminiErrorClassification {
  httpStatus: number;
  upstreamCode: string | null;
  isQuotaError: boolean;
  isDailyQuota: boolean;
  isTransientOverload: boolean;
  failureCategory: GeminiFailureCategory;
  sanitizedTechnicalMessage: string;
}

export interface ChatErrorHttpResponse {
  httpStatus: number;
  body: {
    success: false;
    error: string;
    errorCode: 'GEMINI_QUOTA_EXHAUSTED' | 'AI_ASSISTANT_UNAVAILABLE';
    quotaExceeded: boolean;
    dailyQuotaExhausted: boolean;
    language: SupportedAssistantLanguage;
    localizedMessages: Record<SupportedAssistantLanguage, string>;
  };
}

export function normalizeAssistantLanguage(lang: unknown): SupportedAssistantLanguage {
  if (lang === 'hi' || lang === 'te' || lang === 'en') {
    return lang;
  }
  return 'en';
}

export function redactSensitiveDetails(input: string, extraSecret?: string): string {
  let cleaned = String(input || '');
  if (extraSecret && extraSecret.length >= 8) {
    cleaned = cleaned.split(extraSecret).join('[REDACTED_KEY]');
  }
  cleaned = cleaned
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key["':=\s]+)[^\s"',}]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED_TOKEN]');
  return cleaned;
}

function tryParseEmbeddedJson(rawText: string): any | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const startIdx = trimmed.indexOf('{');
    const endIdx = trimmed.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      try {
        return JSON.parse(trimmed.slice(startIdx, endIdx + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function collectErrorStrings(err: any, depth = 0): string[] {
  if (!err || depth > 3) return [];
  if (typeof err === 'string') return [err];

  const parts: string[] = [];
  if (typeof err.message === 'string') parts.push(err.message);
  if (typeof err.status === 'string') parts.push(err.status);
  if (typeof err.code === 'string') parts.push(err.code);
  if (typeof err.statusText === 'string') parts.push(err.statusText);
  if (err.error && typeof err.error === 'object') {
    if (typeof err.error.message === 'string') parts.push(err.error.message);
    if (typeof err.error.status === 'string') parts.push(err.error.status);
    if (typeof err.error.code === 'string') parts.push(err.error.code);
    if (Array.isArray(err.error.details)) {
      parts.push(JSON.stringify(err.error.details));
    }
  }
  if (Array.isArray(err.details)) {
    parts.push(JSON.stringify(err.details));
  }
  if (err.cause) {
    parts.push(...collectErrorStrings(err.cause, depth + 1));
  }
  return parts;
}

export function classifyGeminiError(err: any, configuredApiKey?: string): GeminiErrorClassification {
  const rawMessage = typeof err?.message === 'string' ? err.message : String(err || 'Unknown upstream AI error');
  const parsed = tryParseEmbeddedJson(rawMessage);

  let httpStatus = 502;
  const numericCandidates = [
    err?.status,
    err?.statusCode,
    err?.code,
    err?.error?.code,
    err?.cause?.status,
    err?.cause?.statusCode,
    parsed?.error?.code,
    parsed?.code,
  ];
  for (const candidate of numericCandidates) {
    if (typeof candidate === 'number' && candidate >= 400 && candidate < 600) {
      httpStatus = candidate;
      break;
    }
  }

  const upstreamCodeCandidates = [
    parsed?.error?.status,
    parsed?.status,
    err?.error?.status,
    typeof err?.status === 'string' ? err.status : null,
    typeof err?.code === 'string' ? err.code : null,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  let upstreamCode = upstreamCodeCandidates[0] || null;

  const combinedText = [rawMessage, parsed?.error?.message, ...collectErrorStrings(err)]
    .filter(Boolean)
    .join(' | ');

  const hasResourceExhausted = /RESOURCE_EXHAUSTED/i.test(combinedText);
  if (hasResourceExhausted && !upstreamCode) {
    upstreamCode = 'RESOURCE_EXHAUSTED';
  }

  const has429 =
    httpStatus === 429 ||
    /\b429\b/.test(combinedText) && /(too many requests|quota|rate.?limit|resource_exhausted|generativelanguage)/i.test(combinedText);

  const hasQuotaPhrase =
    /(exceeded your current quota|quota exceeded|rateLimitExceeded|userRateLimitExceeded|QuotaFailure|too many requests|free_tier_requests|RequestsPerDay|TokensPerDay)/i.test(
      combinedText
    );

  const isQuotaError = hasResourceExhausted || httpStatus === 429 || has429 || hasQuotaPhrase;
  if (isQuotaError && httpStatus !== 429) {
    httpStatus = 429;
  }

  const isDailyQuota =
    isQuotaError &&
    (/(PerDay|RequestsPerDay|TokensPerDay|free_tier|daily|GenerateRequestsPerDayPerProjectPerModel|QuotaFailure)/i.test(
      combinedText
    ) ||
      hasResourceExhausted);

  const isAuthOrPermissionError =
    !isQuotaError &&
    (httpStatus === 401 ||
      httpStatus === 403 ||
      /(UNAUTHENTICATED|PERMISSION_DENIED|API_KEY_INVALID|API key not valid|invalid api key|insufficient authentication)/i.test(
        combinedText
      ));

  const isInvalidRequestError =
    !isQuotaError &&
    !isAuthOrPermissionError &&
    (httpStatus === 400 ||
      httpStatus === 404 ||
      /(INVALID_ARGUMENT|NOT_FOUND|BAD_REQUEST)/i.test(combinedText));

  const isTransientOverload =
    !isQuotaError &&
    !isAuthOrPermissionError &&
    !isInvalidRequestError &&
    (httpStatus === 503 ||
      upstreamCode === 'UNAVAILABLE' ||
      /\b503\b/i.test(combinedText) && /(unavailable|high demand|overload|service unavailable)/i.test(combinedText) ||
      /(currently experiencing high demand|spikes in demand are usually temporary|model is overloaded|the service is currently unavailable)/i.test(
        combinedText
      ));

  const failureCategory: GeminiFailureCategory = isQuotaError
    ? 'QUOTA_EXHAUSTED'
    : isAuthOrPermissionError
    ? 'AUTH_OR_PERMISSION_ERROR'
    : isInvalidRequestError
    ? 'INVALID_REQUEST'
    : isTransientOverload
    ? 'TRANSIENT_MODEL_OVERLOAD_503'
    : 'UPSTREAM_ERROR';

  const extractedMsg = parsed?.error?.message || rawMessage;
  const sanitizedTechnicalMessage = redactSensitiveDetails(extractedMsg, configuredApiKey || process.env.GEMINI_API_KEY);

  return {
    httpStatus,
    upstreamCode,
    isQuotaError,
    isDailyQuota,
    isTransientOverload,
    failureCategory,
    sanitizedTechnicalMessage,
  };
}

export function isTransientModelOverloadError(err: any, configuredApiKey?: string): boolean {
  return classifyGeminiError(err, configuredApiKey).isTransientOverload;
}

export function buildChatAssistantErrorResponse(
  err: any,
  language: SupportedAssistantLanguage,
  configuredApiKey?: string
): {
  classification: GeminiErrorClassification;
  httpResponse: ChatErrorHttpResponse;
} {
  const safeLang = normalizeAssistantLanguage(language);
  const classification = classifyGeminiError(err, configuredApiKey);

  if (classification.isQuotaError) {
    return {
      classification,
      httpResponse: {
        httpStatus: 503,
        body: {
          success: false,
          error: FRIENDLY_QUOTA_MESSAGES[safeLang],
          errorCode: 'GEMINI_QUOTA_EXHAUSTED',
          quotaExceeded: true,
          dailyQuotaExhausted: classification.isDailyQuota,
          language: safeLang,
          localizedMessages: { ...FRIENDLY_QUOTA_MESSAGES },
        },
      },
    };
  }

  return {
    classification,
    httpResponse: {
      httpStatus: 503,
      body: {
        success: false,
        error: FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES[safeLang],
        errorCode: 'AI_ASSISTANT_UNAVAILABLE',
        quotaExceeded: false,
        dailyQuotaExhausted: false,
        language: safeLang,
        localizedMessages: { ...FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES },
      },
    },
  };
}

// ==========================================
// Non-Retry Daily Quota Cooldown Guard
// Prevents hammering an exhausted daily Gemini quota on repeated requests.
// Automatically resets if the configured API key changes or cooldown expires.
// ==========================================
const DAILY_QUOTA_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const SHORT_RATE_LIMIT_COOLDOWN_MS = 30 * 1000; // 30 seconds

interface QuotaCooldownState {
  blockedUntilMs: number;
  isDailyQuota: boolean;
  keyFingerprint: string;
  recordedAt: string;
}

let chatQuotaCooldown: QuotaCooldownState | null = null;

function computeKeyFingerprint(apiKey?: string): string {
  const raw = (apiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!raw) return 'none';
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

export function getActiveChatQuotaCooldown(apiKey?: string, nowMs = Date.now()): {
  active: boolean;
  isDailyQuota: boolean;
  remainingSec: number;
} {
  if (!chatQuotaCooldown) {
    return { active: false, isDailyQuota: false, remainingSec: 0 };
  }
  const currentFingerprint = computeKeyFingerprint(apiKey);
  if (chatQuotaCooldown.keyFingerprint !== currentFingerprint || nowMs >= chatQuotaCooldown.blockedUntilMs) {
    chatQuotaCooldown = null;
    return { active: false, isDailyQuota: false, remainingSec: 0 };
  }
  return {
    active: true,
    isDailyQuota: chatQuotaCooldown.isDailyQuota,
    remainingSec: Math.max(1, Math.ceil((chatQuotaCooldown.blockedUntilMs - nowMs) / 1000)),
  };
}

export function recordChatQuotaExhaustion(
  classification: GeminiErrorClassification,
  apiKey?: string,
  nowMs = Date.now()
): void {
  if (!classification.isQuotaError) return;
  const durationMs = classification.isDailyQuota ? DAILY_QUOTA_COOLDOWN_MS : SHORT_RATE_LIMIT_COOLDOWN_MS;
  chatQuotaCooldown = {
    blockedUntilMs: nowMs + durationMs,
    isDailyQuota: classification.isDailyQuota,
    keyFingerprint: computeKeyFingerprint(apiKey),
    recordedAt: new Date(nowMs).toISOString(),
  };
}

export function resetChatQuotaCooldown(): void {
  chatQuotaCooldown = null;
}

export function logGeminiErrorSecurely(params: {
  route: string;
  language?: SupportedAssistantLanguage;
  classification: GeminiErrorClassification;
  err?: any;
}): void {
  const { route, language, classification, err } = params;
  const redactedStack =
    typeof err?.stack === 'string'
      ? redactSensitiveDetails(err.stack.split('\n').slice(0, 4).join(' | '), process.env.GEMINI_API_KEY)
      : undefined;

  console.error('[UrbanEye Gemini API Error]', {
    timestamp: new Date().toISOString(),
    route,
    language: language || 'en',
    category: classification.isDailyQuota
      ? 'GEMINI_DAILY_QUOTA_EXHAUSTED'
      : classification.isQuotaError
      ? 'GEMINI_RATE_LIMIT_429'
      : 'GEMINI_UPSTREAM_ERROR',
    upstreamHttpStatus: classification.httpStatus,
    upstreamCode: classification.upstreamCode,
    message: classification.sanitizedTechnicalMessage.slice(0, 600),
    ...(redactedStack ? { stackPreview: redactedStack.slice(0, 400) } : {}),
  });
}
