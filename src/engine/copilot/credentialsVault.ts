import crypto from 'node:crypto';
import { importLegacyModule } from '../legacyBridge.js';

export interface IntegrationCredentialSummary {
  provider: string;
  credential_key: string;
  label: string;
  metadata: Record<string, any>;
  is_active: boolean;
  created_by: string | null;
  updated_at: string;
}

export interface SaveCredentialInput {
  provider: string;
  credentialKey: string;
  label?: string;
  secretValue: string;
  metadata?: Record<string, any>;
  updatedBy?: string;
}

export interface CredentialsVaultDeps {
  supabaseAdmin: any;
  encryptionKeyMaterial?: string;
}

function deriveEncryptionKey(customMaterial?: string): Buffer {
  const raw =
    customMaterial ||
    process.env.CREDENTIALS_ENCRYPTION_KEY ||
    process.env.SUPABASE_JWT_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'mas3-local-dev-vault-key';

  return crypto.createHash('sha256').update(String(raw)).digest();
}

export function encryptSecret(plaintext: string, customMaterial?: string): {
  encrypted_value: string;
  iv: string;
  auth_tag: string;
} {
  const key = deriveEncryptionKey(customMaterial);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encrypted_value: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    auth_tag: authTag.toString('base64'),
  };
}

export function decryptSecret(
  payload: { encrypted_value: string; iv: string; auth_tag: string },
  customMaterial?: string
): string {
  const key = deriveEncryptionKey(customMaterial);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(payload.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(payload.auth_tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.encrypted_value, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

async function resolveVaultDeps(overrides?: Partial<CredentialsVaultDeps>): Promise<CredentialsVaultDeps> {
  if (overrides?.supabaseAdmin) {
    return overrides as CredentialsVaultDeps;
  }
  const { supabaseAdmin } = await importLegacyModule('services/supabase.js');
  return {
    supabaseAdmin,
    encryptionKeyMaterial: overrides?.encryptionKeyMaterial,
  };
}

/**
 * Valida y normaliza credenciales conocidas (ej. JSON de Service Account de Google)
 * para extraer metadatos públicos seguros sin exponer claves privadas.
 */
export function normalizeAndValidateCredential(
  provider: string,
  credentialKey: string,
  rawSecret: string
): { normalizedSecret: string; metadata: Record<string, any> } {
  const trimmed = String(rawSecret || '').trim();
  if (!trimmed) {
    throw new Error('El valor de la credencial no puede estar vacío.');
  }

  if (
    (provider === 'google_workspace' || provider === 'google_sheets') &&
    credentialKey === 'google_service_account_json'
  ) {
    let parsed: any;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(
        'El JSON de la cuenta de servicio de Google no es válido. Asegúrate de pegar el contenido completo del archivo .json descargado desde Google Cloud.'
      );
    }
    if (!parsed?.client_email || !parsed?.private_key) {
      throw new Error(
        'El JSON de Google debe incluir "client_email" y "private_key". Verifica que sea una clave de Service Account.'
      );
    }
    return {
      normalizedSecret: JSON.stringify(parsed),
      metadata: {
        client_email: String(parsed.client_email),
        project_id: parsed.project_id ? String(parsed.project_id) : null,
        auth_type: 'service_account',
      },
    };
  }

  return {
    normalizedSecret: trimmed,
    metadata: {
      length: trimmed.length,
    },
  };
}

export async function saveIntegrationCredential(
  input: SaveCredentialInput,
  depOverrides?: Partial<CredentialsVaultDeps>
): Promise<IntegrationCredentialSummary> {
  const deps = await resolveVaultDeps(depOverrides);
  const provider = String(input.provider || '').trim().toLowerCase();
  const credentialKey = String(input.credentialKey || '').trim().toLowerCase();

  if (!/^[a-z0-9_]{2,64}$/.test(provider)) {
    throw new Error('El proveedor debe estar en snake_case (ej: google_workspace).');
  }
  if (!/^[a-z0-9_]{2,64}$/.test(credentialKey)) {
    throw new Error('La clave de credencial debe estar en snake_case (ej: google_service_account_json).');
  }

  const { normalizedSecret, metadata: extractedMeta } = normalizeAndValidateCredential(
    provider,
    credentialKey,
    input.secretValue
  );

  const encrypted = encryptSecret(normalizedSecret, deps.encryptionKeyMaterial);
  const nowIso = new Date().toISOString();
  const mergedMeta = {
    ...extractedMeta,
    ...(input.metadata || {}),
  };

  const row = {
    provider,
    credential_key: credentialKey,
    label: String(input.label || `${provider}.${credentialKey}`).trim(),
    encrypted_value: encrypted.encrypted_value,
    iv: encrypted.iv,
    auth_tag: encrypted.auth_tag,
    metadata: mergedMeta,
    is_active: true,
    created_by: input.updatedBy || 'admin_copilot',
    updated_at: nowIso,
  };

  const { data, error } = await deps.supabaseAdmin
    .from('integration_credentials')
    .upsert(row, { onConflict: 'provider,credential_key' })
    .select('provider, credential_key, label, metadata, is_active, created_by, updated_at')
    .single();

  if (error) throw error;
  return data as IntegrationCredentialSummary;
}

export async function listIntegrationCredentialsStatus(
  provider?: string,
  depOverrides?: Partial<CredentialsVaultDeps>
): Promise<IntegrationCredentialSummary[]> {
  const deps = await resolveVaultDeps(depOverrides);
  let query = deps.supabaseAdmin
    .from('integration_credentials')
    .select('provider, credential_key, label, metadata, is_active, created_by, updated_at')
    .eq('is_active', true)
    .order('provider', { ascending: true });

  if (provider) {
    query = query.eq('provider', provider.trim().toLowerCase());
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data || []) as IntegrationCredentialSummary[];
}

export async function getDecryptedCredential(
  provider: string,
  credentialKey: string,
  depOverrides?: Partial<CredentialsVaultDeps>
): Promise<{ secret: string; metadata: Record<string, any> } | null> {
  const deps = await resolveVaultDeps(depOverrides);
  const { data, error } = await deps.supabaseAdmin
    .from('integration_credentials')
    .select('encrypted_value, iv, auth_tag, metadata')
    .eq('provider', provider.trim().toLowerCase())
    .eq('credential_key', credentialKey.trim().toLowerCase())
    .eq('is_active', true)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  const secret = decryptSecret(
    {
      encrypted_value: data.encrypted_value,
      iv: data.iv,
      auth_tag: data.auth_tag,
    },
    deps.encryptionKeyMaterial
  );

  return {
    secret,
    metadata: (data.metadata || {}) as Record<string, any>,
  };
}
