"""Loopback MLX fixture for qualifying an Assistant schema with real guided decoding."""

import argparse
import json
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from uuid import uuid4

import mlx.core as mx
import numpy as np
import xgrammar as xgr
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_logits_processors, make_sampler


class GrammarLogits:
    def __init__(self, grammar, vocab_size):
        self.matcher = xgr.GrammarMatcher(grammar)
        self.mask = xgr.allocate_token_bitmask(1, vocab_size)
        self.vocab_size = vocab_size
        self.prefill = True

    def __call__(self, tokens, logits):
        if self.prefill:
            self.prefill = False
        elif not self.matcher.accept_token(tokens[-1].item()):
            raise RuntimeError("Decoded token violated the compiled schema")
        if self.matcher.is_terminated() or not self.matcher.fill_next_token_bitmask(self.mask):
            return logits
        allowed = np.unpackbits(self.mask.numpy().view(np.uint8), axis=1, bitorder="little")
        return mx.where(mx.array(allowed[:, :self.vocab_size]).astype(mx.bool_), logits, -mx.inf)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", help="An MLX model identifier or a local snapshot path")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--temperature", type=float, default=0)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--trace", type=Path, help="Save qualification requests and responses to a new JSON Lines file")
    args = parser.parse_args()
    model, tokenizer, config = load(args.model, return_config=True)
    vocab_size = config.get("text_config", config)["vocab_size"]
    info = xgr.TokenizerInfo.from_huggingface(tokenizer._tokenizer, vocab_size=vocab_size,
                                            stop_token_ids=sorted(tokenizer.eos_token_ids))
    compiler = xgr.GrammarCompiler(info)

    class ModelEndpoint(BaseHTTPRequestHandler):
        def send_json(self, status, value):
            payload = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send_json(404, {"error": "Unknown route"})
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 1_000_000:
                    raise ValueError("Expected a bounded request body")
                body = json.loads(self.rfile.read(size))
                if body["model"] != args.model or "structured_outputs" in body:
                    raise ValueError("Use this model and the response_format JSON schema field")
                limit = int(body.get("max_tokens", 8192))
                if not 1 <= limit <= 8192:
                    raise ValueError("Expected between 1 and 8192 output tokens")
                generation = {"max_tokens": limit,
                              "sampler": make_sampler(float(body.get("temperature", args.temperature))),
                              "logits_processors": make_logits_processors(repetition_penalty=1.08, repetition_context_size=128)}
                if "response_format" in body:
                    response_format = body["response_format"]
                    if response_format["type"] != "json_schema":
                        raise ValueError("Expected a JSON schema response format")
                    schema = response_format["json_schema"]["schema"]
                    grammar = compiler.compile_json_schema(schema, any_whitespace=False, separators=(",", ":"))
                    generation["logits_processors"].append(GrammarLogits(grammar, vocab_size))
                prompt = tokenizer.apply_chat_template(body["messages"], add_generation_prompt=True, tokenize=False,
                                                       enable_thinking=False)
            except (ValueError, KeyError, TypeError, RuntimeError) as error:
                return self.send_json(400, {"error": str(error)})
            pieces = []
            try:
                mx.random.seed(args.seed)
                for chunk in stream_generate(model, tokenizer, prompt, **generation):
                    pieces.append(chunk.text)
            except RuntimeError as error:
                return self.send_json(500, {"error": str(error)})
            result = {"id": str(uuid4()), "choices": [
                {"message": {"content": "".join(pieces)}, "finish_reason": chunk.finish_reason},
            ], "usage": {"prompt_tokens": chunk.prompt_tokens, "completion_tokens": chunk.generation_tokens}}
            if trace:
                trace.write(json.dumps({"request": body, "response": result}, ensure_ascii=False) + "\n")
                trace.flush()
            self.send_json(200, result)

    trace_file = args.trace.open("x", encoding="utf-8") if args.trace else nullcontext()
    with trace_file as trace, HTTPServer(("127.0.0.1", args.port), ModelEndpoint) as server:
        print(f"http://127.0.0.1:{server.server_port}/v1", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
