import artwork from '../assets/gtm.png';
import mark from '../assets/brand.png';

export function BrandMark({className = '', size = 64}: {className?: string; size?: number}) {
  return <img className={`brand-mark ${className}`} width={size} height={size}
              src={mark} alt="" draggable={false} aria-hidden="true"/>;
}

export function BrandArtwork() {
  return <div className="gtm-artwork" aria-hidden="true">
    <img src={artwork} alt="" draggable={false}/>
  </div>;
}
