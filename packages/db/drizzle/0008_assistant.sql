-- Lino: asistente IA con Gemini (M5). Hilos y mensajes de conversación. Aditiva: no cambia tablas existentes.
-- Las tablas por usuario tienen RLS: user_id debe coincidir con app.current_user_id.

-- ---------- Hilos ----------

CREATE TABLE assistant_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX assistant_threads_user_updated_idx ON assistant_threads (user_id, updated_at DESC);

-- ---------- Mensajes ----------

CREATE TABLE assistant_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES assistant_threads (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  -- Herramientas usadas al responder: nombre, estado y, si quedó pendiente, proposalId.
  tool_calls_json jsonb,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX assistant_messages_thread_created_idx ON assistant_messages (thread_id, created_at ASC);

-- ---------- Triggers de propiedad ----------

-- El hilo de un mensaje debe ser del mismo usuario (las claves foráneas no pasan por RLS).
-- La búsqueda del hilo corre con RLS: un hilo ajeno no se ve y la inserción falla.
CREATE OR REPLACE FUNCTION assert_assistant_thread_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  thread_owner text;
BEGIN
  SELECT t.user_id INTO thread_owner FROM assistant_threads t WHERE t.id = NEW.thread_id;
  IF thread_owner IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'La conversación no existe o no pertenece al usuario'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER assistant_messages_assert_thread_owner
  BEFORE INSERT OR UPDATE OF thread_id, user_id ON assistant_messages
  FOR EACH ROW EXECUTE FUNCTION assert_assistant_thread_owner();

-- ---------- Row Level Security ----------

ALTER TABLE assistant_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_threads_isolation ON assistant_threads
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE assistant_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_messages_isolation ON assistant_messages
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

-- ---------- Permisos del rol de aplicación ----------

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE assistant_threads, assistant_messages TO lino_app;
