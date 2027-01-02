import {useEffect,useState} from 'react';
export function useVisualEffects(){
 const [enabled,setEnabled]=useState(()=>{try{return localStorage.getItem('lagophone-effects')!=='off'}catch{return true}}),[visible,setVisible]=useState(()=>!document.hidden&&document.hasFocus()),[reduced,setReduced]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
 useEffect(()=>{try{localStorage.setItem('lagophone-effects',enabled?'on':'off')}catch{}},[enabled]);
 useEffect(()=>{const media=matchMedia('(prefers-reduced-motion: reduce)'),motion=()=>setReduced(media.matches),visibility=()=>setVisible(!document.hidden&&document.hasFocus()),blur=()=>setVisible(false),focus=()=>setVisible(!document.hidden&&document.hasFocus());media.addEventListener('change',motion);document.addEventListener('visibilitychange',visibility);window.addEventListener('blur',blur);window.addEventListener('focus',focus);visibility();return()=>{media.removeEventListener('change',motion);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('blur',blur);window.removeEventListener('focus',focus)}},[]);
 return {enabled,setEnabled,running:enabled&&visible,reduced};
}
