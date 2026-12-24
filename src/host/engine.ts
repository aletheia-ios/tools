import { type HostOptions, install, type Transport } from "./emulator";

/**
 * The entry bundled into `dist/host-emulator.js`, evaluated inside the engine after the html
 * bridge.
 *
 * It leaves one global behind, `__emulate(transport, options)`, which installs `__host`. The
 * caller decides the transport: fixtures written into the same script for `check`, Node
 * functions handed across the vm boundary for `live`.
 */
const scope = globalThis as {
  __emulate?: (transport: Transport, options: HostOptions) => void;
};

scope.__emulate = (transport, options) => install(globalThis, transport, options);
