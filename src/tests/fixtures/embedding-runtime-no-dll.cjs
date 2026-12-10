"use strict";

const { Module } = require("node:module");
const path = require("node:path");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = (specifier, ...args) =>
  specifier === "onnxruntime-node"
    ? path.join(__dirname, "isolated-onnx", "dist", "index.js")
    : originalResolve.call(Module, specifier, ...args);
