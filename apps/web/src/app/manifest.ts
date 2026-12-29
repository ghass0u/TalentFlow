import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'TalentFlow',
    short_name: 'TalentFlow',
    start_url: '/app',
    display: 'standalone',
    background_color: '#F7F6F2',
    theme_color: '#111426',
    icons: [{ src: '/brand/talentflow-mark.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
