// In-process D1 stand-in for the cloud API and browser tests. All queries
// run against the shipping schema in a private, ephemeral SQLite database.
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";

export const schema=readFileSync(new URL("../cloud/schema.sql",import.meta.url),"utf8");
function row(value) {
  if (!value) return null;
  return Object.fromEntries(Object.entries(value).map(([key,field])=>
    [key,field instanceof Uint8Array ? Array.from(field) : field]));
}

export function createTestD1() {
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const env={SAVES:{
    prepare(sql) {
      const query=db.prepare(sql);
      return {bind(...params) {
        const args=params.map(p=>p instanceof ArrayBuffer ? new Uint8Array(p) : p);
        return {
          first() {return row(query.get(...args));},
          all() {return {success:true,results:query.all(...args).map(row)};},
          run() {return {success:true,meta:query.run(...args)};},
        };
      }};
    },
  }};
  return {db,env};
}
