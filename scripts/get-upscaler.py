#!/usr/bin/env python3
"""Makes assets/ai/upscale-x2.onnx from the original Real-ESRGAN weights.

  python3 scripts/get-upscaler.py

Model: realesr-general-x4v3 (Xintao Wang and others, BSD 3-Clause),
https://github.com/xinntao/Real-ESRGAN. Only needs Python itself.

The network makes a picture four times as large. We want twice, so the average
of each 2x2 block of its output is worked into the last layer (the sums are the
same, only fewer). Pixels go in and out as bytes, and the weights are stored in
half precision.
"""
import array, io, os, pickle, struct, sys, urllib.request, zipfile

URL = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'ai')

# ---- the weights: a zip with a pickle that only may describe tensors

def read_weights(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    root = next(n for n in z.namelist() if n.endswith('/data.pkl'))[:-len('data.pkl')]

    class Weights(dict): pass  # the file sets an attribute on it
    class Reader(pickle.Unpickler):
        def find_class(self, module, name):
            if (module, name) == ('collections', 'OrderedDict'): return Weights
            if (module, name) == ('torch._utils', '_rebuild_tensor_v2'):
                return lambda storage, offset, size, stride, *rest: (storage, offset, size, stride)
            if (module, name) == ('torch', 'FloatStorage'): return 'float'
            raise pickle.UnpicklingError(f'{module}.{name} is not expected here')
        def persistent_load(self, pid):
            assert pid[0] == 'storage' and pid[1] == 'float', pid
            a = array.array('f'); a.frombytes(z.read(f'{root}data/{pid[2]}')); return a

    state = Reader(io.BytesIO(z.read(root + 'data.pkl'))).load()
    out = {}
    for name, (a, offset, size, stride) in state['params'].items():
        want, n = [], 1
        for s in reversed(size): want.insert(0, n); n *= s
        assert list(stride) == want, name
        out[name] = (list(size), a[offset:offset + n])
    return out

# ---- a very small writer for the ONNX format (protocol buffers)

def varint(n):
    out = b''
    while True:
        b = n & 127; n >>= 7
        out += bytes([b | (128 if n else 0)])
        if not n: return out
def num(field, n): return varint(field << 3) + varint(n)
def msg(field, data): data = data.encode() if isinstance(data, str) else data; return varint(field << 3 | 2) + varint(len(data)) + data

FLOAT, UINT8, INT64, HALF = 1, 2, 7, 10
def tensor(name, dims, kind, raw): return b''.join(num(1, d) for d in dims) + num(2, kind) + msg(8, name) + msg(9, raw)
def attr(name, v):
    if isinstance(v, str): return msg(1, name) + msg(4, v) + num(20, 3)
    if isinstance(v, list): return msg(1, name) + b''.join(num(8, x) for x in v) + num(20, 7)
    return msg(1, name) + num(3, v) + num(20, 2)
def node(op, inputs, outputs, **attrs):
    return b''.join(msg(1, i) for i in inputs) + b''.join(msg(2, o) for o in outputs) + msg(3, op + '_' + outputs[0]) + msg(4, op) + b''.join(msg(5, attr(k, v)) for k, v in attrs.items())
def value(name, kind, dims):
    shape = b''.join(msg(1, num(1, d) if isinstance(d, int) else msg(2, d)) for d in dims)
    return msg(1, name) + msg(2, msg(1, num(1, kind) + msg(2, shape)))

def build(weights, half):
    kind, code = (HALF, 'e') if half else (FLOAT, 'f')
    raw = lambda values: struct.pack(f'<{len(values)}{code}', *values)
    nodes, inits = [], []
    const = lambda name, dims, values: inits.append(tensor(name, dims, kind, raw(values)))
    layers = sorted({int(k.split('.')[1]) for k in weights})
    last = layers[-1]
    # Bytes, a row of RGB pixels after another -> 0..1, a plane per colour.
    const('k255', [], [255.0]); const('zero', [], [0.0]); const('one', [], [1.0])
    nodes += [node('Cast', ['rgb'], ['f'], to=kind), node('Div', ['f', 'k255'], ['n']), node('Transpose', ['n'], ['x'], perm=[0, 3, 1, 2])]
    cur = 'x'
    for i in layers:
        size, w = weights[f'body.{i}.weight']
        if len(size) == 1:  # PReLU, one slope per channel
            const(f's{i}', [size[0], 1, 1], w)
            nodes.append(node('PRelu', [cur, f's{i}'], [f'h{i}']))
        else:
            b = weights[f'body.{i}.bias'][1]
            if i == last:  # 48 = 3 colours x 4 x 4 -> 12 = 3 x 2 x 2
                assert size[0] == 48
                per = len(w) // 48
                def mean(values, step):
                    out = []
                    for c in range(3):
                        for y in range(2):
                            for x in range(2):
                                of = [c * 16 + (y * 2 + dy) * 4 + x * 2 + dx for dy in (0, 1) for dx in (0, 1)]
                                out += [sum(values[o * step + k] for o in of) / 4 for k in range(step)]
                    return out
                w, b, size = mean(w, per), mean(b, 1), [12] + size[1:]
            const(f'w{i}', size, w); const(f'b{i}', [size[0]], b)
            nodes.append(node('Conv', [cur, f'w{i}', f'b{i}'], [f'h{i}'], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
        cur = f'h{i}'
    # The network draws the difference to the plainly enlarged picture.
    inits.append(tensor('twice', [4], FLOAT, struct.pack('<4f', 1, 1, 2, 2)))
    nodes += [
        node('DepthToSpace', [cur], ['detail'], blocksize=2, mode='CRD'),
        node('Resize', ['x', '', 'twice'], ['plain'], mode='nearest', coordinate_transformation_mode='asymmetric', nearest_mode='floor'),
        node('Add', ['detail', 'plain'], ['sum']), node('Clip', ['sum', 'zero', 'one'], ['c']), node('Mul', ['c', 'k255'], ['m']),
        node('Round', ['m'], ['r']), node('Transpose', ['r'], ['t'], perm=[0, 2, 3, 1]), node('Cast', ['t'], ['big'], to=UINT8)]
    graph = b''.join(msg(1, n) for n in nodes) + msg(2, 'upscale-x2') + b''.join(msg(5, t) for t in inits) \
        + msg(11, value('rgb', UINT8, [1, 'h', 'w', 3])) + msg(12, value('big', UINT8, [1, 'H', 'W', 3]))
    return num(1, 8) + msg(2, 'get-upscaler.py') + msg(7, graph) + msg(8, msg(1, '') + num(2, 16))

if __name__ == '__main__':
    src = sys.argv[1] if len(sys.argv) > 1 else None
    data = open(src, 'rb').read() if src else urllib.request.urlopen(URL).read()
    weights = read_weights(data)
    os.makedirs(OUT, exist_ok=True)
    for name, half in [('upscale-x2.onnx', True)] + ([('upscale-x2-full.onnx', False)] if '--full' in sys.argv else []):
        model = build(weights, half)
        with open(os.path.join(OUT, name), 'wb') as f: f.write(model)
        print(name, f'{len(model) / 1e6:.1f} MB', len(weights), 'weights')
