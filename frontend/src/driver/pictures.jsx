import { CircleEllipsis, Fuel, PackageOpen, Siren, UtensilsCrossed, Wrench } from 'lucide-react';

// Drawn so that they are understood without reading.
const Draw = ({ children }) => <svg className="pic" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const icon = (Icon) => function Picture() { return <Icon className="pic" strokeWidth={1.7} aria-hidden />; };

export const kindPictures = {
  toll: () => <Draw><path d="M8 42V20h9v22M5 42h15M12.500 20v-5" /><path d="M17 24l26-13v6L17 30" /><path d="M25 20v5.500M33 16v5.500" /></Draw>,
  diesel: icon(Fuel), repair: icon(Wrench), food: icon(UtensilsCrossed), loading: icon(PackageOpen), police: icon(Siren), other: icon(CircleEllipsis)
};
export const checkPictures = {
  tyres: () => <Draw><circle cx="24" cy="24" r="19" /><circle cx="24" cy="24" r="10" /><circle cx="24" cy="24" r="2.500" /><path d="M24 5v4M24 39v4M5 24h4M39 24h4M10.600 10.600l2.800 2.800M34.600 34.600l2.800 2.800M37.400 10.600l-2.800 2.800M13.400 34.600l-2.800 2.800" /></Draw>,
  brakes: () => <Draw><circle cx="21" cy="26" r="16" /><circle cx="21" cy="26" r="5" /><path d="M27 7.500a19.500 19.500 0 0 1 13.500 14l-8 2.500a11.500 11.500 0 0 0-8-8.500z" fill="currentColor" /></Draw>,
  lights: () => <Draw><path d="M22 9h4c9 0 16 6.500 16 15s-7 15-16 15h-4c-3-4-4-9-4-15s1-11 4-15z" /><path d="M12 14l-7-2M11 24H4M12 34l-7 2" /></Draw>,
  oil: () => <Draw><path d="M8 22h22v15a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3z" /><path d="M13 22v-6h12v6M30 28l11-12" /><path d="M42 23c2 3 3 4.500 3 6a3 3 0 0 1-6 0c0-1.500 1-3 3-6z" fill="currentColor" /></Draw>,
  water: () => <Draw><path d="M24 5c8 10 12 16 12 22a12 12 0 0 1-24 0c0-6 4-12 12-22z" /><path d="M18 28a6 6 0 0 0 6 6M6 43c3-2.500 6-2.500 9 0s6 2.500 9 0 6-2.500 9 0 6 2.500 9 0" /></Draw>,
  mirrors: () => <Draw><rect x="18" y="6" width="20" height="33" rx="6" /><path d="M18 14H9v20h9M24 27l8-10M25 34l7-9" /></Draw>,
  tarpaulin: () => <Draw><path d="M5 27h38v10H5z" /><path d="M5 27C8 13 16 9 24 9s16 4 19 18M15 11.500V27M24 9v18M33 11.500V27" /><circle cx="14" cy="40" r="3" fill="currentColor" /><circle cx="34" cy="40" r="3" fill="currentColor" /></Draw>,
  papers: () => <Draw><path d="M11 5h18l9 9v29H11z" /><path d="M29 5v9h9M17 22h15M17 29h15M17 36h8" /></Draw>
};
