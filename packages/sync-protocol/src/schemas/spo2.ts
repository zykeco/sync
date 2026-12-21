/** How a reading in `spo2_readings` came about: the band on its own, or started by the user. */
export const SPO2_READING_SOURCES = ['automatic', 'on_demand'] as const;
export type Spo2ReadingSource = (typeof SPO2_READING_SOURCES)[number];
