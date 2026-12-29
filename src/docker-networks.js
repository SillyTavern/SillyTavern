import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import isDocker from 'is-docker';

/**
 * Names under which a container reaches the machine that Docker runs on.
 */
export const DOCKER_HOSTNAMES = Object.freeze(['host.docker.internal', 'gateway.docker.internal']);

/**
 * Whether the container shares the network of its host (network_mode: host). Its networks are then those of the
 * host, such as the home network. Docker's own bridge is only visible in this case.
 * @returns {boolean} True if the container uses the network of the host, or if that is unknown.
 */
function usesHostNetwork() {
    try {
        return fs.readdirSync('/sys/class/net').includes('docker0');
    } catch {
        return true;
    }
}

/**
 * Gets the private addresses that belong to the Docker setup of this container: the host, and the networks that
 * the container shares with other containers. Inside a container they take the place of loopback.
 * @returns {Promise<string[]>} Addresses and CIDR ranges. Empty outside of Docker.
 */
export async function getDockerPrivateRanges() {
    if (!isDocker()) {
        return [];
    }

    const ranges = new Set();

    for (const hostname of DOCKER_HOSTNAMES) {
        try {
            ranges.add((await dns.promises.lookup(hostname)).address);
        } catch {
            // Docker on Linux only knows these names if the container is configured for it
        }
    }

    if (!usesHostNetwork()) {
        for (const { internal, cidr } of Object.values(os.networkInterfaces()).flat()) {
            if (!internal && cidr && !cidr.startsWith('fe80:')) {
                ranges.add(cidr);
            }
        }
    }

    return [...ranges];
}
