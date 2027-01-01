CREATE TABLE a_child (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES b_parent(id));
CREATE TABLE b_parent (id TEXT PRIMARY KEY);
INSERT INTO b_parent (id) VALUES ('p1');
INSERT INTO a_child (id, parent_id) VALUES ('c1', 'p1');
