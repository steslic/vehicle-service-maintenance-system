-- Private DuckDB baseline, not a source-ID/time high-water mark.
CREATE SCHEMA etl;
CREATE TABLE etl.SweepState (
    Singleton INTEGER PRIMARY KEY CHECK (Singleton=1),
    Version INTEGER NOT NULL,
    DefinitionHash VARCHAR NOT NULL,
    CatalogHash VARCHAR NOT NULL,
    InstanceID UUID NOT NULL,
    Revision BIGINT NOT NULL CHECK (Revision>0),
    GenerationLoadID UUID NOT NULL,
    SnapshotDigest VARCHAR NOT NULL,
    SnapshotStartedUTC TIMESTAMP NOT NULL,
    SnapshotFinishedUTC TIMESTAMP NOT NULL
);
CREATE TABLE etl.SourceRows (
    SourceTable VARCHAR NOT NULL,
    SourceKey VARCHAR NOT NULL,
    Payload VARCHAR NOT NULL,
    PRIMARY KEY (SourceTable,SourceKey)
);
