import mark from '../assets/flight-g.svg?no-inline';

export function BrandMark({className = '', size = 64}: {className?: string; size?: number}) {
  return <img className={`brand-mark ${className}`} width={size} height={size}
              src={mark} alt="" draggable={false} aria-hidden="true"/>;
}

export function BrandArtwork() {
  return <div className="gtm-artwork" aria-hidden="true">
    <img src={mark} alt="" draggable={false}/>
  </div>;
}
