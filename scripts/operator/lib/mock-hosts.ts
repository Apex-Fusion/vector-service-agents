// The public origins of the mock systems: the defaults of the settings `OPERATOR_MOCK_PUBLIC_BASE` and `OPERATOR_MOCK_MTLS_BASE`. A task reads the two origins from its settings, and never from here.
// The env files of the agents hold the two origins, and the task `tenant` sends its call to the first. Each origin is an https origin: a scheme, one host name, and no path.
export const MOCK_PUBLIC_BASE = 'https://mp-mock-systems.vector.apexfusion.org';
export const MOCK_MTLS_BASE = 'https://mp-mock-systems-mtls.vector.apexfusion.org';
