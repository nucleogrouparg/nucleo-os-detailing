-- ============================================================
-- Nucleo OS Detailing · schema 018
-- Sub-rol DENTRO de un cliente: quién asignado a ese cliente es el "dueño"
-- (ve y hace todo en su panel, nunca lo frena la matriz de user_client_permisos
-- de sql/017) y quién es "empleado" (sí queda sujeto a esa matriz).
--
-- profiles.role sigue siendo lo que separa Núcleo de todo el resto (admin
-- ve todos los clientes). rol_cliente es un nivel más abajo: separa, DENTRO
-- del equipo de un mismo cliente, quién tiene el acceso completo de siempre
-- y quién puede quedar restringido.
-- ============================================================

alter table public.user_clients
  add column if not exists rol_cliente text not null default 'dueno'
    check (rol_cliente in ('dueno', 'empleado'));

notify pgrst, 'reload schema';
