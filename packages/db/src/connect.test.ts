import { describe, expect, it } from "vitest";
import { sqlTarget } from "./connect.js";
import { testServer } from "./test-database.js";

const CONNECTION = "Server=127.0.0.1,14335;Database=kitchen_trial;User Id=sa;Password=Made_Up_1!;TrustServerCertificate=true";

describe("sqlTarget", () => {
  it("is nothing until a database is named", () => {
    expect(sqlTarget({})).toBeNull();
    expect(sqlTarget({ SQL_SERVER: "made-up.database.windows.net" })).toBeNull();
  });

  it("names where it will connect without the password", () => {
    expect(sqlTarget({ SQL_CONNECTION_STRING: CONNECTION })?.label).toBe("127.0.0.1 / kitchen_trial");
    expect(sqlTarget({ SQL_SERVER: "made-up", SQL_DATABASE: "db" })?.label).toBe("made-up / db");
  });

  it("refuses to choose when a local trial and Azure are both set", () => {
    expect(() => sqlTarget({ SQL_CONNECTION_STRING: CONNECTION, SQL_SERVER: "made-up" })).toThrow(/not both/);
  });

  it.skipIf(!testServer)("connects with the connection string", async () => {
    const pool = await sqlTarget({ SQL_CONNECTION_STRING: `${testServer};Database=master` })!.connect();
    expect((await pool.request().query("SELECT 1 AS one")).recordset[0].one).toBe(1);
    await pool.close();
  });
});
