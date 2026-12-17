// Postgres text cannot contain NUL. Escape backslashes too so names stay distinct.
export const postgresName = (name: string) => JSON.stringify(name).slice(1, -1);
