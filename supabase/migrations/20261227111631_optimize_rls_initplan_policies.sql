-- Optimize all 12 RLS policies to evaluate auth.uid() once per statement via (select auth.uid())

ALTER POLICY monitored_assets_select_own ON public.monitored_assets
  USING ((select auth.uid()) = user_id);

ALTER POLICY monitored_assets_insert_own ON public.monitored_assets
  WITH CHECK ((select auth.uid()) = user_id);

ALTER POLICY monitored_assets_update_own ON public.monitored_assets
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

ALTER POLICY monitored_assets_delete_own ON public.monitored_assets
  USING ((select auth.uid()) = user_id);

ALTER POLICY processing_logs_select_own_asset ON public.processing_logs
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = processing_logs.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_schedules_select_own_asset ON public.asset_schedules
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_schedules.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_alert_configs_select_own_asset ON public.asset_alert_configs
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_alert_configs.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_alert_configs_insert_own_asset ON public.asset_alert_configs
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_alert_configs.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_alert_configs_update_own_asset ON public.asset_alert_configs
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_alert_configs.asset_id
        AND a.user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_alert_configs.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_alert_configs_delete_own_asset ON public.asset_alert_configs
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_alert_configs.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY alert_history_select_own_asset ON public.alert_history
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = alert_history.asset_id
        AND a.user_id = (select auth.uid())
    )
  );

ALTER POLICY asset_observations_select_own_asset ON public.asset_observations
  USING (
    EXISTS (
      SELECT 1
      FROM public.monitored_assets a
      WHERE a.id = asset_observations.asset_id
        AND a.user_id = (select auth.uid())
    )
  );
