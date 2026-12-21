import { expect, test } from "bun:test";
import { connect, createServer } from "node:net";

import { startGuardProxy } from "./guardProxy.ts";

test("does not dial once the download it served has ended", async () => {
  let dialled = 0;
  const target = createServer(() => (dialled += 1));
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const address = target.address();
  const targetPort = typeof address === "object" && address ? address.port : 0;

  const asked = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();
  const proxy = await startGuardProxy({
    check: async () => {
      asked.resolve();
      await checked.promise;
      return { status: "allowed", addresses: ["127.0.0.1"] };
    },
  });
  const session = proxy.open(() => {});
  const client = connect(Number(new URL(session.url).port), "127.0.0.1");
  client.on("error", () => {});
  const auth = Buffer.from(`${session.user}:${session.password}`).toString("base64");
  client.write(
    `CONNECT files.example:${targetPort} HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
  );

  await asked.promise;
  session.close();
  checked.resolve();
  await Bun.sleep(100);

  expect(dialled).toBe(0);
  client.destroy();
  await proxy.close();
  target.close();
});
