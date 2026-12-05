/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const authorityOwner = 'oci_admission_owner';
export const authoritySubmitter = 'oci_admission_submitter';
export const authorityReader = 'oci_admission_reader';

export const admissionAuthoritySchema = `
CREATE ROLE ${authorityOwner} NOLOGIN;
CREATE SCHEMA oci_admission AUTHORIZATION ${authorityOwner};
SET LOCAL ROLE ${authorityOwner};
REVOKE ALL ON SCHEMA oci_admission FROM PUBLIC;
CREATE TABLE oci_admission.binding (
  authority uuid PRIMARY KEY,
  registry text COLLATE "C" NOT NULL CHECK (octet_length(registry) BETWEEN 1 AND 509),
  enrollment text COLLATE "C" NOT NULL CHECK (enrollment ~ '^[0-9a-f]{64}$'),
  previous_head text COLLATE "C" NOT NULL CHECK (previous_head ~ '^[0-9a-f]{64}$'),
  job_id text COLLATE "C" NOT NULL CHECK (job_id ~ '^[0-9a-f]{64}$'),
  effect_id text COLLATE "C" NOT NULL CHECK (effect_id ~ '^[0-9a-f]{64}$'),
  wire bytea NOT NULL CHECK (octet_length(wire) BETWEEN 1 AND 8192),
  transition_id text COLLATE "C" NOT NULL UNIQUE CHECK (transition_id ~ '^[0-9a-f]{64}$'),
  resulting_head text COLLATE "C" NOT NULL CHECK (resulting_head ~ '^[0-9a-f]{64}$' AND resulting_head <> previous_head)
);
CREATE TABLE oci_admission.event (
  LIKE oci_admission.binding INCLUDING ALL,
  FOREIGN KEY (authority) REFERENCES oci_admission.binding (authority)
);
CREATE VIEW oci_admission.projection AS
  SELECT b.authority, b.registry, b.enrollment, b.previous_head,
    CASE WHEN e.authority IS NULL THEN 0 ELSE 1 END AS sequence,
    COALESCE(e.resulting_head, b.previous_head) AS head, e.transition_id, e.job_id, e.effect_id, e.wire
  FROM oci_admission.binding b LEFT JOIN oci_admission.event e USING (authority);

CREATE FUNCTION oci_admission.admit(scope_id uuid, expected_head text, signed_request bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE enrolled oci_admission.binding%ROWTYPE;
BEGIN
  SELECT * INTO enrolled FROM oci_admission.binding WHERE authority = scope_id FOR UPDATE;
  IF NOT FOUND OR expected_head IS DISTINCT FROM enrolled.previous_head OR signed_request IS DISTINCT FROM enrolled.wire THEN
    RAISE EXCEPTION 'Admission differs from enrollment' USING ERRCODE = '22023';
  END IF;
  INSERT INTO oci_admission.event SELECT enrolled.* ON CONFLICT (authority) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM oci_admission.event e WHERE e.authority = scope_id AND e IS NOT DISTINCT FROM
    ROW(enrolled.*)::oci_admission.event) THEN
    RAISE EXCEPTION 'Admission differs from the committed event' USING ERRCODE = '22023';
  END IF;
  RETURN enrolled.transition_id;
END;
$$;
REVOKE ALL ON FUNCTION oci_admission.admit(uuid, text, bytea) FROM PUBLIC;
GRANT USAGE ON SCHEMA oci_admission TO ${authoritySubmitter}, ${authorityReader};
GRANT EXECUTE ON FUNCTION oci_admission.admit(uuid, text, bytea) TO ${authoritySubmitter};
GRANT SELECT ON oci_admission.projection TO ${authorityReader};
`;

export async function provisionAdmissionAuthority(admin, submitterPassword, readerPassword) {
  for (const password of [submitterPassword, readerPassword]) {
    if (!/^[a-f0-9-]{36}$/u.test(password)) throw new Error('Expected a generated admission credential.');
  }
  await admin.query(`BEGIN;
    CREATE ROLE ${authoritySubmitter} LOGIN PASSWORD '${submitterPassword}';
    CREATE ROLE ${authorityReader} LOGIN PASSWORD '${readerPassword}';
    ALTER ROLE ${authoritySubmitter} SET synchronous_commit = 'local';
    ${admissionAuthoritySchema}
    COMMIT;`);
}
