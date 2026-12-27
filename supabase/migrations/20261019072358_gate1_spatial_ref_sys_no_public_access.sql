REVOKE ALL PRIVILEGES ON TABLE public.spatial_ref_sys FROM anon, authenticated, PUBLIC, service_role;
GRANT SELECT ON TABLE public.spatial_ref_sys TO service_role;
