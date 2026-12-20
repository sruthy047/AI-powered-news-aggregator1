import spaceImage from '../assets/images/story_space_exoplanet_1797763555612.jpg';
import aiImage from '../assets/images/story_ai_research_1797763556061.jpg';
import energyImage from '../assets/images/story_clean_energy_1797763557502.jpg';

export interface ScienceStory {
  id: string;
  category: string;
  headline: string;
  description: string;
  dateLabel: string;
  dateTime: string;
  image: string;
  imageAlt: string;
  externalUrl: string;
  sourceName: string;
}

export const SCIENCE_STORIES: ScienceStory[] = [
  {
    id: 'space-beyond-solar-system',
    category: 'SPACE & ASTRONOMY',
    headline: 'Exploring the Universe: New Discoveries Beyond Our Solar System',
    description:
      'Scientists are using advanced space observation technologies to study distant planets, explore distant galaxies and uncover new mysteries about our universe.',
    dateLabel: 'December 18, 2026',
    dateTime: '2026-12-18',
    image: spaceImage,
    imageAlt: 'A distant rocky exoplanet illuminated by pale starlight beside translucent dust rings in deep space',
    externalUrl: 'https://science.nasa.gov/exoplanets/',
    sourceName: 'NASA Science',
  },
  {
    id: 'ai-scientific-research',
    category: 'ARTIFICIAL INTELLIGENCE',
    headline: 'How Artificial Intelligence Is Changing Scientific Research',
    description:
      'Artificial intelligence is helping researchers analyse complex information, recognise patterns and accelerate discoveries across different scientific fields.',
    dateLabel: 'December 16, 2026',
    dateTime: '2026-12-16',
    image: aiImage,
    imageAlt: 'Optical glass prisms and a silicon wafer reflecting cool blue daylight inside a minimalist scientific laboratory',
    externalUrl: 'https://www.sciencedaily.com/news/computers_math/artificial_intelligence/',
    sourceName: 'ScienceDaily',
  },
  {
    id: 'future-clean-energy',
    category: 'ENVIRONMENT',
    headline: 'The Future of Clean Energy: Innovations Transforming Our Planet',
    description:
      'New developments in renewable energy and sustainable technologies are opening possibilities for a cleaner and more environmentally responsible future.',
    dateLabel: 'December 14, 2026',
    dateTime: '2026-12-14',
    image: energyImage,
    imageAlt: 'Aerial view of white offshore wind turbines arranged symmetrically across calm coastal water at sunrise',
    externalUrl: 'https://www.esa.int/Applications/Observing_the_Earth',
    sourceName: 'ESA',
  },
];
