import type { GuardrailCheckResult, GuardrailViolation, PromptBlockRecord } from './types.js';

const M2_PRICE_PATTERNS: RegExp[] = [
  /\$\s*1[.,]?000[.,]?000\s*(?:cop\s*)?(?:por\s*|\/\s*)?(?:m2|m²|metro\s*cuadrado)/i,
  /(?:el\s+metro\s+cuadrado|el\s+m2|el\s+m²|por\s+metro\s+cuadrado)\s+(?:cuesta|vale|es\s+de|est[aá]\s+en|sale\s+a)\s+\$?\s*(?:1[.,]?000[.,]?000|un\s+mill[oó]n)/i,
  /(?:un\s+mill[oó]n|1\s*mill[oó]n)\s*(?:de\s+pesos\s*)?(?:por|el)\s*(?:m2|m²|metro\s*cuadrado)/i,
  /\$\s*1[.,]?000[.,]?000\s*\/\s*m[2²]/i,
];

const FALSE_HANDOFF_CLAIM_PATTERN =
  /(?:te\s+(?:he\s+)?(?:pasado|transferido|conectado|derivado)|ya\s+pas[eé]\s+(?:tu\s+caso|la\s+conversaci[oó]n)|un\s+asesor\s+humano\s+(?:se\s+pondr[aá]|ya\s+va\s+a\s+contactarte|te\s+atender[aá]\s+en\s+breve))/i;

const QUESTION_OR_CTA_PATTERN =
  /(\?|¿|cu[eé]ntame|dime|ind[ií]came|comp[aá]rteme|te\s+parece|arrancamos|agendamos|qu[eé]\s+opinas)/i;

export function validateAgentResponse(
  responseText: string,
  options: {
    executedTools: string[];
    activeGuardrails: PromptBlockRecord[];
  }
): GuardrailCheckResult {
  const text = String(responseText || '').trim();
  const activeKeys = new Set(
    options.activeGuardrails.filter((g) => g.is_active).map((g) => g.block_key)
  );
  const violations: GuardrailViolation[] = [];

  if (!text) {
    violations.push({
      code: 'empty_response',
      severity: 'block',
      message: 'La respuesta del agente está vacía.',
    });
  }

  if (activeKeys.has('guardrail_no_m2_price') || activeKeys.size === 0) {
    const leakedUnitPrice = M2_PRICE_PATTERNS.some((re) => re.test(text));
    if (leakedUnitPrice) {
      violations.push({
        code: 'leaked_m2_unit_price',
        severity: 'block',
        message: 'La respuesta menciona un valor fijo de $1.000.000 por m², lo cual está prohibido.',
      });
    }
  }

  if (activeKeys.has('guardrail_human_handoff_tool') || activeKeys.size === 0) {
    const claimedHandoff = FALSE_HANDOFF_CLAIM_PATTERN.test(text);
    const executedHandoff = options.executedTools.includes('solicitar_agente_humano');
    if (claimedHandoff && !executedHandoff) {
      violations.push({
        code: 'handoff_without_tool',
        severity: 'block',
        message: 'La respuesta afirma haber transferido a un asesor humano sin haber ejecutado solicitar_agente_humano.',
      });
    }
  }

  if (activeKeys.has('guardrail_microstep')) {
    if (text && !QUESTION_OR_CTA_PATTERN.test(text)) {
      violations.push({
        code: 'missing_microstep',
        severity: 'warn',
        message: 'La respuesta no cierra con una pregunta o llamado a la acción claro.',
      });
    }
  }

  const blocking = violations.filter((v) => v.severity === 'block');
  const correctionPrompt =
    blocking.length > 0
      ? `CORRECCIÓN OBLIGATORIA DE GUARDRAILS:\n${blocking
          .map((b) => `- ${b.message}`)
          .join('\n')}\nReescribe tu respuesta cumpliendo estrictamente estas reglas.`
      : null;

  return {
    passed: blocking.length === 0,
    violations,
    correctionPrompt,
  };
}
