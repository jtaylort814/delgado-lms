import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { config } from "./config.js";

function assertKey(key) {
  const clean = String(key || "").replaceAll("\\", "/");
  if (!clean || clean.startsWith("/") || clean.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid object key.");
  }
  return clean;
}

export function createObjectStore({
  bucket = config.s3Bucket,
  localPath = config.localStoragePath,
  region = config.awsRegion
} = {}) {
  if (bucket) {
    const client = new S3Client({ region });
    return {
      provider: "s3",
      async put(key, body, contentType) {
        const safeKey = assertKey(key);
        await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key: safeKey,
          Body: body,
          ContentType: contentType || "application/octet-stream",
          ServerSideEncryption: "AES256"
        }));
        return safeKey;
      },
      async get(key) {
        const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
        return {
          body: Buffer.from(await response.Body.transformToByteArray()),
          contentType: response.ContentType || "application/octet-stream"
        };
      },
      async delete(key) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
      }
    };
  }

  const root = resolve(localPath);
  function localFile(key) {
    const file = resolve(root, assertKey(key));
    if (file !== root && !file.startsWith(`${root}${sep}`)) throw new Error("Invalid object key.");
    return file;
  }
  return {
    provider: "local",
    async put(key, body, contentType) {
      const file = localFile(key);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, body);
      await writeFile(`${file}.content-type`, contentType || "application/octet-stream");
      return key;
    },
    async get(key) {
      const file = localFile(key);
      const [body, contentType] = await Promise.all([
        readFile(file),
        readFile(`${file}.content-type`, "utf8").catch((error) => {
          if (error.code === "ENOENT") return "application/octet-stream";
          throw error;
        })
      ]);
      return { body, contentType };
    },
    async delete(key) {
      const file = localFile(key);
      await Promise.all([
        unlink(file).catch(ignoreMissing),
        unlink(`${file}.content-type`).catch(ignoreMissing)
      ]);
    }
  };
}

function ignoreMissing(error) {
  if (error.code !== "ENOENT") throw error;
}
