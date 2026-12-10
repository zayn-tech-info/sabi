import { describe, expect, it } from "vitest";
import { base58Encode } from "../src/lib/solana";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  compileV0Message,
  computeUnitLimitInstruction,
  decompileV0Message,
  describeMessage,
  memoInstruction,
  parseTransaction,
  readMessage,
  serializeTransaction,
  type Instruction,
} from "../src/lib/solanaTx";

const k = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const PAYER = k(1);
const PROGRAM = k(2);
const BLOCKHASH = k(3);
const TABLE_A = k(40);
const TABLE_B = k(41);

const swap: Instruction = {
  programId: PROGRAM,
  accounts: [
    { pubkey: PAYER, isSigner: true, isWritable: true },
    { pubkey: k(10), isSigner: false, isWritable: true }, // in table A
    { pubkey: k(11), isSigner: false, isWritable: false }, // in table A
    { pubkey: k(12), isSigner: false, isWritable: true }, // static
    { pubkey: k(13), isSigner: false, isWritable: false }, // in table B
    { pubkey: k(14), isSigner: true, isWritable: false }, // a second, read-only signer
  ],
  data: Uint8Array.from([9, 8, 7]),
};

describe("version 0 messages", () => {
  it("round-trips instructions, loading table accounts and keeping signers and programs static", () => {
    const instructions = [computeUnitLimitInstruction(280_000), swap, memoInstruction("hi #abc")];
    // The payer and the program are in table A too: they must still be written out.
    const tables = { [TABLE_A]: [PAYER, k(11), k(10), PROGRAM], [TABLE_B]: [k(13)] };
    const msg = compileV0Message({
      payer: PAYER,
      instructions,
      lookupTables: tables,
      recentBlockhash: BLOCKHASH,
    });
    const head = readMessage(msg);
    expect(head.version).toBe(0);
    expect(head.requiredSignatures).toBe(2);
    expect(head.accountKeys[0]).toBe(PAYER);
    expect(head.accountKeys).toContain(PROGRAM);
    expect(head.accountKeys).not.toContain(k(10));
    expect(head.accountKeys).not.toContain(k(13));
    expect(describeMessage(msg).programs.slice(0, 1)).toEqual([COMPUTE_BUDGET_PROGRAM_ID]);

    const back = decompileV0Message(msg, tables);
    expect(back.payer).toBe(PAYER);
    expect(back.recentBlockhash).toBe(BLOCKHASH);
    expect(back.instructions.map((i) => i.programId)).toEqual([
      COMPUTE_BUDGET_PROGRAM_ID,
      PROGRAM,
      MEMO_PROGRAM_ID,
    ]);
    expect(back.instructions[1]!.accounts).toEqual(swap.accounts);
    expect(Array.from(back.instructions[1]!.data)).toEqual([9, 8, 7]);
    expect(new TextDecoder().decode(back.instructions[2]!.data)).toBe("hi #abc");

    // It serializes as a transaction with one slot per signer.
    const tx = parseTransaction(
      serializeTransaction([new Uint8Array(64), new Uint8Array(64)], msg),
    );
    expect(tx.version).toBe(0);
  });

  it("works without lookup tables, and an account used twice keeps its strongest flags", () => {
    const twice: Instruction = {
      programId: PROGRAM,
      accounts: [{ pubkey: k(20), isSigner: false, isWritable: false }],
      data: new Uint8Array(),
    };
    const again: Instruction = {
      programId: PROGRAM,
      accounts: [{ pubkey: k(20), isSigner: false, isWritable: true }],
      data: Uint8Array.from([1]),
    };
    const msg = compileV0Message({
      payer: PAYER,
      instructions: [twice, again],
      recentBlockhash: BLOCKHASH,
    });
    const back = decompileV0Message(msg);
    expect(back.requiredSignatures).toBe(1);
    // In a message an account has one set of flags: writable, because one instruction needs it.
    expect(back.instructions[0]!.accounts[0]).toEqual({
      pubkey: k(20),
      isSigner: false,
      isWritable: true,
    });
    expect(readMessage(msg).accountKeys).toEqual([PAYER, k(20), PROGRAM]);
  });

  it("checks its inputs", () => {
    expect(() => computeUnitLimitInstruction(0)).toThrow();
    expect(() => computeUnitLimitInstruction(1_400_001)).toThrow();
    expect(() => memoInstruction("")).toThrow();
    expect(() =>
      decompileV0Message(
        compileV0Message({
          payer: PAYER,
          instructions: [swap],
          lookupTables: { [TABLE_A]: [k(10)] },
          recentBlockhash: BLOCKHASH,
        }),
      ),
    ).toThrow("Unknown lookup table");
  });
});
