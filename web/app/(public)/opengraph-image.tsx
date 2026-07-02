import { ImageResponse } from 'next/og';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'PulseBoard — Real-time Team Health for Engineering Teams';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: '#ffffff',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ fontSize: 64, fontWeight: 700, color: '#111827' }}>PulseBoard</div>
        <div style={{ fontSize: 32, color: '#4b5563', marginTop: 16 }}>
          Real-time team health for engineering teams
        </div>
      </div>
    ),
    { ...size }
  );
}
