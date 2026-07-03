'use client';

// WHY THIS IS THE HIGHEST-PRIORITY ACCESSIBILITY SURFACE (from skill):
// This page is used by team members via magic link — no login, possibly on mobile,
// potentially with assistive technology. All three response types must be
// screen-reader navigable.

import { useEffect, useRef, useState } from 'react';
import { apiClient, ApiError } from '@/lib/api-client';

// ---------------------------------------------------------------------------
// API CONTRACT (built against issue #6's documented stub — must be honored there)
//
//   GET  /api/v1/pulses/respond/:token
//     200 -> PulseQuestion (below)
//     4xx -> { statusCode, message, errorCode } — errorCode signals why the
//            token is unusable (expired / already used / invalid signature).
//
//   POST /api/v1/pulses/respond/:token
//     body -> { value: number | string }   (number for scale, string otherwise)
//     201/200 -> success (body ignored)
//     4xx     -> { statusCode, message, errorCode }
//
// The response type discriminator is `responseType`: 'scale' | 'emoji' | 'text'.
// ---------------------------------------------------------------------------

type ResponseType = 'scale' | 'emoji' | 'text';

interface PulseQuestion {
  question: string;
  responseType: ResponseType;
  // Optional context the API may include; safe to omit.
  pulseTitle?: string;
}

// Error codes issue #6 is expected to return for an unusable token. We degrade
// gracefully for anything unrecognized, so this list is advisory, not load-bearing.
const TOKEN_ERROR_CODES = new Set([
  'MAGIC_LINK_EXPIRED',
  'MAGIC_LINK_ALREADY_USED',
  'MAGIC_LINK_INVALID',
  'PULSE_TOKEN_EXPIRED',
  'PULSE_TOKEN_USED',
  'PULSE_TOKEN_INVALID',
]);

const EMOJI_OPTIONS = [
  { value: 'very_bad', emoji: '😞', label: 'Very bad' },
  { value: 'bad', emoji: '😕', label: 'Bad' },
  { value: 'neutral', emoji: '😐', label: 'Neutral' },
  { value: 'good', emoji: '🙂', label: 'Good' },
  { value: 'very_good', emoji: '😄', label: 'Very good' },
];

const SCALE_VALUES = Array.from({ length: 10 }, (_, i) => i + 1);

type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; pulse: PulseQuestion }
  | { phase: 'load-error'; message: string; kind: 'token' | 'network' };

export function ResponseForm({ token }: { token: string }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' });

  // Selected answer: number for scale, string for emoji/text.
  const [answer, setAnswer] = useState<number | string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; kind: 'token' | 'network' | 'validation' } | null>(
    null,
  );
  const [isSubmitted, setIsSubmitted] = useState(false);

  const successHeadingRef = useRef<HTMLHeadingElement>(null);

  // --- Validate token + fetch question on mount --------------------------
  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const pulse = await apiClient.get<PulseQuestion>(
          `/pulses/respond/${encodeURIComponent(token)}`,
        );
        if (active) setState({ phase: 'ready', pulse });
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError) {
          const isTokenProblem =
            (err.errorCode && TOKEN_ERROR_CODES.has(err.errorCode)) ||
            err.statusCode === 401 ||
            err.statusCode === 403 ||
            err.statusCode === 404 ||
            err.statusCode === 410;
          setState({
            phase: 'load-error',
            kind: isTokenProblem ? 'token' : 'network',
            message: isTokenProblem
              ? 'This link is no longer valid. Pulse links expire after 24 hours and can only be used once.'
              : 'Something went wrong loading this pulse. Please try again.',
          });
        } else {
          setState({
            phase: 'load-error',
            kind: 'network',
            message: 'We could not reach the server. Check your connection and try again.',
          });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [token]);

  // Move focus to the success heading so screen-reader + keyboard users land
  // on the confirmation rather than being stranded on a now-removed form.
  useEffect(() => {
    if (isSubmitted) successHeadingRef.current?.focus();
  }, [isSubmitted]);

  const isAnswerEmpty =
    answer === '' || (typeof answer === 'string' && answer.trim() === '');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.phase !== 'ready') return;

    if (isAnswerEmpty) {
      setSubmitError({
        kind: 'validation',
        message:
          state.pulse.responseType === 'text'
            ? 'Please enter a response before submitting.'
            : 'Please select an option before submitting.',
      });
      return;
    }

    setSubmitError(null);
    setIsSubmitting(true);
    try {
      await apiClient.post(`/pulses/respond/${encodeURIComponent(token)}`, {
        value: answer,
      });
      setIsSubmitted(true);
    } catch (err) {
      if (err instanceof ApiError) {
        const isTokenProblem =
          (err.errorCode && TOKEN_ERROR_CODES.has(err.errorCode)) ||
          err.statusCode === 401 ||
          err.statusCode === 403 ||
          err.statusCode === 410;
        setSubmitError({
          kind: isTokenProblem ? 'token' : 'network',
          message: isTokenProblem
            ? 'This link can no longer accept responses. It may have expired or already been used.'
            : 'We could not submit your response. Please try again.',
        });
      } else {
        setSubmitError({
          kind: 'network',
          message: 'We could not reach the server. Check your connection and try again.',
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Success state -----------------------------------------------------
  if (isSubmitted) {
    return (
      <div role="status" className="text-center">
        <div aria-hidden="true" className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-success text-2xl text-white">
          ✓
        </div>
        {/* tabIndex=-1 so we can programmatically move focus here on success */}
        <h1
          ref={successHeadingRef}
          tabIndex={-1}
          className="text-xl font-semibold text-gray-900 focus-visible:outline-none"
        >
          Thanks — your response was recorded
        </h1>
        <p className="mt-2 text-gray-700">
          Your answer is anonymous. You can safely close this page.
        </p>
      </div>
    );
  }

  // --- Loading state -----------------------------------------------------
  if (state.phase === 'loading') {
    return (
      <div className="text-center">
        {/* role=status so assistive tech announces the loading state */}
        <p role="status" className="text-gray-700">
          Loading pulse…
        </p>
      </div>
    );
  }

  // --- Load error state (invalid/expired token or network) ---------------
  if (state.phase === 'load-error') {
    return (
      <div role="alert" className="text-center">
        <h1 className="text-xl font-semibold text-gray-900">
          {state.kind === 'token' ? 'This pulse link isn’t available' : 'Unable to load pulse'}
        </h1>
        <p className="mt-2 text-gray-700">{state.message}</p>
      </div>
    );
  }

  // --- Ready: render the question + the correct input --------------------
  const { pulse } = state;
  const questionId = 'pulse-question';

  return (
    <form onSubmit={handleSubmit} noValidate>
      {pulse.pulseTitle && (
        <p className="mb-1 text-sm font-medium uppercase tracking-wide text-primary-600">
          {pulse.pulseTitle}
        </p>
      )}
      <h1 id={questionId} className="text-xl font-semibold text-gray-900">
        {pulse.question}
      </h1>

      <div className="mt-6">
        {pulse.responseType === 'scale' && (
          <ScaleInput
            labelledBy={questionId}
            value={typeof answer === 'number' ? answer : null}
            onChange={(v) => {
              setAnswer(v);
              setSubmitError(null);
            }}
          />
        )}

        {pulse.responseType === 'emoji' && (
          <EmojiInput
            labelledBy={questionId}
            value={typeof answer === 'string' ? answer : ''}
            onChange={(v) => {
              setAnswer(v);
              setSubmitError(null);
            }}
          />
        )}

        {pulse.responseType === 'text' && (
          <TextInput
            value={typeof answer === 'string' ? answer : ''}
            hasError={submitError?.kind === 'validation'}
            onChange={(v) => {
              setAnswer(v);
              setSubmitError(null);
            }}
          />
        )}
      </div>

      {submitError && (
        <p
          id="response-error"
          role="alert"
          className="mt-4 rounded border border-error bg-red-50 px-3 py-2 text-sm text-error"
        >
          {submitError.message}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        aria-describedby={submitError ? 'response-error' : undefined}
        className="mt-6 w-full rounded bg-primary-600 py-3 font-medium text-white hover:bg-primary-700 focus-visible:ring-2 focus-visible:ring-primary-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isSubmitting ? 'Submitting…' : 'Submit response'}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Scale input: native radios (1–10) give free arrow-key navigation, roving
// tabindex, and single-selection semantics. The visible box is a styled label
// so the real radio stays the accessibility source of truth.
// ---------------------------------------------------------------------------
function ScaleInput({
  labelledBy,
  value,
  onChange,
}: {
  labelledBy: string;
  value: number | null;
  onChange: (v: number) => void;
}) {
  return (
    <fieldset aria-labelledby={labelledBy} aria-required="true">
      <legend className="mb-3 text-sm text-gray-700">
        Choose a rating from 1 (lowest) to 10 (highest).
      </legend>
      <div className="flex flex-wrap gap-2">
        {SCALE_VALUES.map((n) => (
          <label key={n} className="cursor-pointer">
            <input
              type="radio"
              name="scale"
              value={n}
              checked={value === n}
              onChange={() => onChange(n)}
              className="peer sr-only"
            />
            <span className="flex h-11 w-11 items-center justify-center rounded border border-gray-400 bg-white text-gray-900 peer-checked:border-primary-600 peer-checked:bg-primary-600 peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-primary-600 peer-focus-visible:ring-offset-2">
              {n}
            </span>
          </label>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-gray-600">
        <span>1 — Lowest</span>
        <span>10 — Highest</span>
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Emoji input: also a native radio group. Each option carries a text label so
// selection never relies on emoji rendering / color alone. The emoji glyph is
// aria-hidden; the accessible name comes from the visible text label.
// ---------------------------------------------------------------------------
function EmojiInput({
  labelledBy,
  value,
  onChange,
}: {
  labelledBy: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <fieldset aria-labelledby={labelledBy} aria-required="true">
      <legend className="mb-3 text-sm text-gray-700">How are you feeling?</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {EMOJI_OPTIONS.map((opt) => (
          <label key={opt.value} className="cursor-pointer">
            <input
              type="radio"
              name="emoji"
              value={opt.value}
              checked={value === opt.value}
              onChange={() => onChange(opt.value)}
              className="peer sr-only"
            />
            <span className="flex flex-col items-center gap-1 rounded border border-gray-400 bg-white px-2 py-3 text-gray-900 peer-checked:border-primary-600 peer-checked:bg-primary-50 peer-checked:text-primary-900 peer-focus-visible:ring-2 peer-focus-visible:ring-primary-600 peer-focus-visible:ring-offset-2">
              <span aria-hidden="true" className="text-2xl">
                {opt.emoji}
              </span>
              <span className="text-xs font-medium">{opt.label}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Text input: labelled textarea with a character limit and live counter.
// ---------------------------------------------------------------------------
const TEXT_MAX = 500;

function TextInput({
  value,
  hasError,
  onChange,
}: {
  value: string;
  hasError: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <label htmlFor="text-response" className="mb-1 block text-sm font-medium text-gray-700">
        Your response
      </label>
      <textarea
        id="text-response"
        value={value}
        maxLength={TEXT_MAX}
        rows={4}
        aria-required="true"
        aria-invalid={hasError ? 'true' : undefined}
        aria-describedby={`text-counter${hasError ? ' response-error' : ''}`}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded border border-gray-400 px-3 py-2 text-gray-900 focus-visible:ring-2 focus-visible:ring-primary-600 focus-visible:ring-offset-2"
      />
      <p id="text-counter" className="mt-1 text-right text-xs text-gray-600">
        {value.length}/{TEXT_MAX}
      </p>
    </div>
  );
}
