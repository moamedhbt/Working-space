-- Schéma PostgreSQL / Neon — généré depuis le schéma SQLite réel (22 tables métier + 2 tables de conversations Direction).
-- Toutes les colonnes en minuscules, sans guillemets : aucune casse à gérer.
-- Idempotent : ré-exécutable sans erreur (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS ai_daily_usage (
  userid TEXT NOT NULL,
  day TEXT NOT NULL,
  inputtokens BIGINT,
  outputtokens BIGINT,
  totaltokens BIGINT,
  calls BIGINT,
  unknowncalls BIGINT,
  inflightat BIGINT,
  PRIMARY KEY (userid, day)
);

CREATE TABLE IF NOT EXISTS ai_user_limits (
  userid TEXT NOT NULL,
  dailylimit BIGINT,
  PRIMARY KEY (userid)
);

CREATE TABLE IF NOT EXISTS atelier_settings (
  "key" TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (key)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT NOT NULL,
  userid TEXT,
  "user" TEXT,
  "role" TEXT,
  action TEXT,
  details TEXT,
  createdat TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS be_files (
  id TEXT NOT NULL,
  pieceid TEXT,
  categorie TEXT,
  revision TEXT,
  filename TEXT,
  url TEXT,
  sizebytes BIGINT,
  notes TEXT,
  isactive BIGINT,
  uploadedbyid TEXT,
  uploadedby TEXT,
  createdat TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS machines (
  id TEXT NOT NULL,
  nom TEXT,
  type TEXT,
  tauxhoraire DOUBLE PRECISION,
  capacitejourmin BIGINT,
  actif BIGINT,
  enpanne BIGINT,
  heurescompteur DOUBLE PRECISION,
  intervalleentretienh DOUBLE PRECISION,
  dernierentretienh DOUBLE PRECISION,
  dernierentretiendate TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS maintenance_logs (
  id TEXT NOT NULL,
  machineid TEXT,
  type TEXT,
  description TEXT,
  heuresaucompteur DOUBLE PRECISION,
  effectuepar TEXT,
  createdat TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS material_estimates (
  pieceid TEXT NOT NULL,
  payload TEXT,
  updatedby TEXT,
  updatedatms BIGINT,
  PRIMARY KEY (pieceid)
);

CREATE TABLE IF NOT EXISTS operation_stops (
  id TEXT NOT NULL,
  pieceid TEXT,
  operationid TEXT,
  machineid TEXT,
  operateurid TEXT,
  operateurnom TEXT,
  categorie TEXT,
  ciblerole TEXT,
  motif TEXT,
  statut TEXT,
  dureemin BIGINT,
  createdatms BIGINT,
  createdat TEXT,
  resolvedat TEXT,
  resolvedby TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS operations (
  id TEXT NOT NULL,
  pieceid TEXT,
  ordre BIGINT,
  libelle TEXT,
  machineid TEXT,
  machinetyperequis TEXT,
  consignechef TEXT,
  consigneauteur TEXT,
  consigneatms BIGINT,
  operateurid TEXT,
  tempsreglagemin BIGINT,
  tempsunitairemin DOUBLE PRECISION,
  tempsprevumin BIGINT,
  tempsreelmin BIGINT,
  startedat BIGINT,
  statut TEXT,
  quantitebonne BIGINT,
  quantiterebut BIGINT,
  motifrebut TEXT,
  photodebut TEXT,
  photofin TEXT,
  debutstr TEXT,
  finstr TEXT,
  dateplanifiee TEXT,
  estsoustraitance BIGINT,
  soustraitant TEXT,
  dateenvoi TEXT,
  dateretourprevue TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS pannes (
  id TEXT NOT NULL,
  machineid TEXT,
  pieceid TEXT,
  operationid TEXT,
  declareparid TEXT,
  declarepar TEXT,
  motif TEXT,
  statut TEXT,
  dureearretmin BIGINT,
  createdatms BIGINT,
  createdat TEXT,
  resolvedat TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS piece_events (
  id TEXT NOT NULL,
  pieceid TEXT,
  userid TEXT,
  usernom TEXT,
  userrole TEXT,
  eventtype TEXT,
  title TEXT,
  details TEXT,
  createdat TEXT,
  createdatms BIGINT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS pieces (
  id TEXT NOT NULL,
  nom TEXT,
  client TEXT,
  quantiteprevue BIGINT,
  quantiterealisee BIGINT,
  quantiterebut BIGINT,
  delai TEXT,
  urgence TEXT,
  statut TEXT,
  machineid TEXT,
  operateurid TEXT,
  matiere TEXT,
  chutedispo BIGINT,
  achatfait BIGINT,
  fournisseur TEXT,
  outils TEXT,
  benomfichier TEXT,
  beprogramme TEXT,
  bedessin3d TEXT,
  photodebut TEXT,
  photofin TEXT,
  tempsprevumin BIGINT,
  tempsreelmin BIGINT,
  startedat BIGINT,
  debutstr TEXT,
  finstr TEXT,
  planningvalide BIGINT,
  ordreplanning BIGINT,
  prixestime DOUBLE PRECISION,
  prixfinal DOUBLE PRECISION,
  notesqualite TEXT,
  archived BIGINT,
  typemachine TEXT,
  createdbyid TEXT,
  createdby TEXT,
  createdbyrole TEXT,
  validationdirection BIGINT,
  bevalide BIGINT,
  benonrequis BIGINT,
  chefvalide BIGINT,
  estrepriseencours BIGINT,
  cadspecjson TEXT,
  fichetechniquejson TEXT,
  bechatjson TEXT,
  createdat TEXT,
  closedat TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS planning_drafts (
  id TEXT NOT NULL,
  snapshothash TEXT,
  payload TEXT,
  createdatms BIGINT,
  createdby TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS planning_published_segments (
  opid TEXT NOT NULL,
  fingerprint TEXT,
  segmentsjson TEXT,
  PRIMARY KEY (opid)
);

CREATE TABLE IF NOT EXISTS planning_unavailability (
  id TEXT NOT NULL,
  resourcetype TEXT,
  resourceid TEXT,
  startdate TEXT,
  starttime TEXT,
  enddate TEXT,
  endtime TEXT,
  reason TEXT,
  createdby TEXT,
  createdatms BIGINT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS sequences (
  "key" TEXT NOT NULL,
  lastvalue BIGINT,
  PRIMARY KEY (key)
);

CREATE TABLE IF NOT EXISTS trs_record_batches (
  machineid TEXT NOT NULL,
  day TEXT NOT NULL,
  batchesjson TEXT,
  PRIMARY KEY (machineid, day)
);

CREATE TABLE IF NOT EXISTS trs_records (
  machineid TEXT NOT NULL,
  day TEXT NOT NULL,
  plannedminutes DOUBLE PRECISION,
  stopminutes DOUBLE PRECISION,
  idealminutes DOUBLE PRECISION,
  good BIGINT,
  reject BIGINT,
  updatedby TEXT,
  updatedatms BIGINT,
  PRIMARY KEY (machineid, day)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT NOT NULL,
  nom TEXT,
  username TEXT,
  passwordhash TEXT,
  "role" TEXT,
  actif BIGINT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS web_push_keys (
  id BIGINT NOT NULL,
  publickey TEXT,
  privatekey TEXT,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  endpoint TEXT NOT NULL,
  userid TEXT,
  p256dh TEXT,
  auth TEXT,
  createdat BIGINT,
  PRIMARY KEY (endpoint)
);

-- Tables de conversations Direction (branche atelier-travail-postgresql)
CREATE TABLE IF NOT EXISTS direction_conversations (
  userid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  updatedatms BIGINT NOT NULL,
  PRIMARY KEY (userid, id)
);
CREATE TABLE IF NOT EXISTS direction_conversation_messages (
  seq BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  userid TEXT NOT NULL,
  conversationid TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  createdatms BIGINT NOT NULL,
  FOREIGN KEY (userid, conversationid) REFERENCES direction_conversations(userid, id) ON DELETE CASCADE
);
-- Clés étrangères
ALTER TABLE ai_daily_usage DROP CONSTRAINT IF EXISTS fk_ai_daily_usage_0;
ALTER TABLE ai_daily_usage ADD CONSTRAINT fk_ai_daily_usage_0 FOREIGN KEY (userid) REFERENCES users ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE ai_user_limits DROP CONSTRAINT IF EXISTS fk_ai_user_limits_0;
ALTER TABLE ai_user_limits ADD CONSTRAINT fk_ai_user_limits_0 FOREIGN KEY (userid) REFERENCES users ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE be_files DROP CONSTRAINT IF EXISTS fk_be_files_0;
ALTER TABLE be_files ADD CONSTRAINT fk_be_files_0 FOREIGN KEY (uploadedbyid) REFERENCES users ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE be_files DROP CONSTRAINT IF EXISTS fk_be_files_1;
ALTER TABLE be_files ADD CONSTRAINT fk_be_files_1 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE maintenance_logs DROP CONSTRAINT IF EXISTS fk_maintenance_logs_0;
ALTER TABLE maintenance_logs ADD CONSTRAINT fk_maintenance_logs_0 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE material_estimates DROP CONSTRAINT IF EXISTS fk_material_estimates_0;
ALTER TABLE material_estimates ADD CONSTRAINT fk_material_estimates_0 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE operation_stops DROP CONSTRAINT IF EXISTS fk_operation_stops_0;
ALTER TABLE operation_stops ADD CONSTRAINT fk_operation_stops_0 FOREIGN KEY (operateurid) REFERENCES users ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE operation_stops DROP CONSTRAINT IF EXISTS fk_operation_stops_1;
ALTER TABLE operation_stops ADD CONSTRAINT fk_operation_stops_1 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE operation_stops DROP CONSTRAINT IF EXISTS fk_operation_stops_2;
ALTER TABLE operation_stops ADD CONSTRAINT fk_operation_stops_2 FOREIGN KEY (operationid) REFERENCES operations ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE operation_stops DROP CONSTRAINT IF EXISTS fk_operation_stops_3;
ALTER TABLE operation_stops ADD CONSTRAINT fk_operation_stops_3 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE operations DROP CONSTRAINT IF EXISTS fk_operations_0;
ALTER TABLE operations ADD CONSTRAINT fk_operations_0 FOREIGN KEY (operateurid) REFERENCES users ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE operations DROP CONSTRAINT IF EXISTS fk_operations_1;
ALTER TABLE operations ADD CONSTRAINT fk_operations_1 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE operations DROP CONSTRAINT IF EXISTS fk_operations_2;
ALTER TABLE operations ADD CONSTRAINT fk_operations_2 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE pannes DROP CONSTRAINT IF EXISTS fk_pannes_0;
ALTER TABLE pannes ADD CONSTRAINT fk_pannes_0 FOREIGN KEY (declareparid) REFERENCES users ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE pannes DROP CONSTRAINT IF EXISTS fk_pannes_1;
ALTER TABLE pannes ADD CONSTRAINT fk_pannes_1 FOREIGN KEY (operationid) REFERENCES operations ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE pannes DROP CONSTRAINT IF EXISTS fk_pannes_2;
ALTER TABLE pannes ADD CONSTRAINT fk_pannes_2 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE pannes DROP CONSTRAINT IF EXISTS fk_pannes_3;
ALTER TABLE pannes ADD CONSTRAINT fk_pannes_3 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE piece_events DROP CONSTRAINT IF EXISTS fk_piece_events_0;
ALTER TABLE piece_events ADD CONSTRAINT fk_piece_events_0 FOREIGN KEY (pieceid) REFERENCES pieces ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE pieces DROP CONSTRAINT IF EXISTS fk_pieces_0;
ALTER TABLE pieces ADD CONSTRAINT fk_pieces_0 FOREIGN KEY (operateurid) REFERENCES users ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE pieces DROP CONSTRAINT IF EXISTS fk_pieces_1;
ALTER TABLE pieces ADD CONSTRAINT fk_pieces_1 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE planning_published_segments DROP CONSTRAINT IF EXISTS fk_planning_published_segments_0;
ALTER TABLE planning_published_segments ADD CONSTRAINT fk_planning_published_segments_0 FOREIGN KEY (opid) REFERENCES operations ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE trs_record_batches DROP CONSTRAINT IF EXISTS fk_trs_record_batches_0;
ALTER TABLE trs_record_batches ADD CONSTRAINT fk_trs_record_batches_0 FOREIGN KEY (machineid, day) REFERENCES trs_records ("machineid", "day") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE trs_records DROP CONSTRAINT IF EXISTS fk_trs_records_0;
ALTER TABLE trs_records ADD CONSTRAINT fk_trs_records_0 FOREIGN KEY (machineid) REFERENCES machines ("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE web_push_subscriptions DROP CONSTRAINT IF EXISTS fk_web_push_subscriptions_0;
ALTER TABLE web_push_subscriptions ADD CONSTRAINT fk_web_push_subscriptions_0 FOREIGN KEY (userid) REFERENCES users ("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Index
CREATE INDEX IF NOT EXISTS idx_be_files_piece ON be_files (pieceid);
CREATE INDEX IF NOT EXISTS idx_operation_stops_piece ON operation_stops (pieceid);
CREATE INDEX IF NOT EXISTS idx_operation_stops_statut ON operation_stops (statut);
CREATE INDEX IF NOT EXISTS idx_operations_machine ON operations (machineid);
CREATE INDEX IF NOT EXISTS idx_operations_operateur ON operations (operateurid);
CREATE INDEX IF NOT EXISTS idx_operations_piece ON operations (pieceid);
CREATE INDEX IF NOT EXISTS idx_pannes_statut ON pannes (statut);
CREATE INDEX IF NOT EXISTS idx_piece_events_piece ON piece_events (pieceid);
CREATE INDEX IF NOT EXISTS idx_pieces_machine ON pieces (machineid);
CREATE INDEX IF NOT EXISTS idx_pieces_operateur ON pieces (operateurid);
CREATE INDEX IF NOT EXISTS idx_push_user ON web_push_subscriptions (userid);

-- Index conversations Direction
CREATE INDEX IF NOT EXISTS idx_direction_conversation_messages ON direction_conversation_messages (userid, conversationid, seq);
