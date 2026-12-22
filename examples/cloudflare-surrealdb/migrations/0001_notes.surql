DEFINE TABLE note SCHEMAFULL;
DEFINE FIELD body ON note TYPE string;
DEFINE FIELD created_at ON note TYPE datetime DEFAULT time::now() READONLY;
