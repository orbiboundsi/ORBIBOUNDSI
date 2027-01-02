import { AssetService } from '@orbibound-ai/backend';
import { BackendError } from '@orbibound-ai/backend';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@orbibound-ai/database';
import { createSupabaseServerClient } from '../supabase/server';
import { SupabaseAssetRepository } from '../repositories/assets';

export async function getAuthenticatedClient(): Promise<{ userId: string; client: SupabaseClient<Database> }> { const client = createSupabaseServerClient(); const { data: { user }, error } = await client.auth.getUser(); if (error || user === null) throw new BackendError('UNAUTHENTICATED', 'Authentication required'); return { userId: user.id, client }; }

export async function getAuthenticatedAssetContext(): Promise<{ userId: string; client: SupabaseClient<Database>; service: AssetService }> { const { userId, client } = await getAuthenticatedClient(); return { userId, client, service: new AssetService(new SupabaseAssetRepository(client)) }; }

export async function getAuthenticatedAssetService(): Promise<{ userId: string; service: AssetService }> { const { userId, service } = await getAuthenticatedAssetContext(); return { userId, service }; }
