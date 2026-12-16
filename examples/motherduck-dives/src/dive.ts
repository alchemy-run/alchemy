/**
 * Source of the Dive: a React component MotherDuck renders. `useSQLQuery`
 * runs SQL as whoever opens the Dive, so the table name is fully qualified.
 *
 * `REQUIRED_DATABASES` names the databases the Dive attaches. MotherDuck
 * adds it to a source that leaves it out; declaring it keeps the stored
 * source identical to this one.
 */
export const ordersDive = (
  database: string,
) => `import { useSQLQuery } from "@motherduck/react-sql-query";

export const REQUIRED_DATABASES = [
  { type: "database", path: "md:${database}", alias: "${database}" },
];

export default function Dive() {
  const { data, isLoading } = useSQLQuery(\`
    SELECT placed_on, count(*) AS orders, sum(amount) AS revenue
    FROM "${database}"."main"."orders"
    GROUP BY ALL
    ORDER BY placed_on
  \`);

  if (isLoading) return <div>Loading...</div>;

  const rows = Array.isArray(data) ? data : [];

  return (
    <table>
      <thead>
        <tr>
          <th>Day</th>
          <th>Orders</th>
          <th>Revenue</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={String(row.placed_on)}>
            <td>{String(row.placed_on)}</td>
            <td>{Number(row.orders)}</td>
            <td>{Number(row.revenue).toFixed(2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;
